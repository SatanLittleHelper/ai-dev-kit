import { stallThresholdMin } from '../src/stall.mts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmp } from './helpers.mts'

const cli = fileURLToPath(new URL('../src/review/cli.mts', import.meta.url))

// Самодостаточный fake-codex: пишет report (текст — из FAKE_REPORT_TEXT) в --output-last-message,
// печатает thread.started + turn.completed. Подсовываем через SIDECAR_BIN_CODEX (см. runner.test).
function fakeCodex(dir: string): string {
  const file = join(dir, 'fake-codex.mjs')
  writeFileSync(file, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const a = process.argv.slice(2)
const out = a[a.indexOf('--output-last-message') + 1]
writeFileSync(out, process.env.FAKE_REPORT_TEXT || 'VERDICT: NO_MAJOR_ISSUES')
console.log(JSON.stringify({ type: 'thread.started', thread_id: '11111111-1111-1111-1111-111111111111' }))
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 } }))
`)
  chmodSync(file, 0o755)
  return file
}

// tmp-git репо с docs/x.md (doc-path должен лежать внутри cwd).
function repoWithDoc(t: { after: (fn: () => void) => void }): { cwd: string; doc: string; fake: string } {
  const cwd = tmp('sidecar-review-')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  spawnSync('git', ['init', '-q'], { cwd })
  mkdirSync(join(cwd, 'docs'), { recursive: true })
  writeFileSync(join(cwd, 'docs', 'x.md'), '# Doc')
  return { cwd, doc: 'docs/x.md', fake: fakeCodex(cwd) }
}

function call(cwd: string, fake: string | null, args: string[], extraEnv: Record<string, string> = {}) {
  const env: Record<string, string> = { ...(process.env as any), ...extraEnv }
  if (fake) env.SIDECAR_BIN_CODEX = fake
  return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
}

// git-репо с docs/x.md + `.claude/dev-conventions.json` (проектный sidecar-конфиг).
function repoWithConfig(t: { after: (fn: () => void) => void }, config: unknown): { cwd: string; doc: string; fake: string } {
  const { cwd, doc, fake } = repoWithDoc(t)
  mkdirSync(join(cwd, '.claude'), { recursive: true })
  writeFileSync(join(cwd, '.claude', 'dev-conventions.json'), JSON.stringify(config))
  return { cwd, doc, fake }
}

// Global Constraint плана/спеки: `--agent` — только метка хоста (usage); backend выбирается
// `--profile`/`--backend`/конфиггом. Мост `resolveFlags` в review/loop.mts нарушал это, утекая
// `--agent=<host>` в выбор backend-агента. Принудительно глушим claude-бинарь (SIDECAR_BIN_CLAUDE=''),
// чтобы красный путь падал на выборе backend-а, а не на реальном хостовом claude.
test('--agent=claude (метка хоста) не переопределяет backend из sidecar.profile=codex', (t) => {
  const { cwd, doc, fake } = repoWithConfig(t, { sidecar: { profile: 'codex' } })
  const run = call(cwd, fake, ['next', doc, '--agent=claude'], { SIDECAR_BIN_CLAUDE: '' })
  assert.equal(run.status, 0, run.stderr)
  const out = JSON.parse(run.stdout)
  assert.equal(out.agent, 'codex', 'backend из конфига, а не из --agent')
  assert.equal(out.verdict, 'NO_MAJOR_ISSUES')
})

test('--agent=claude не включает codex-only provider-guard на local-профиле (agent=codex+provider)', (t) => {
  const { cwd, doc, fake } = repoWithConfig(t, {
    sidecar: { profile: 'local', profiles: { local: { agent: 'codex', model: 'gpt-test', provider: { baseUrl: 'http://x.test/v1' } } } },
  })
  const run = call(cwd, fake, ['next', doc, '--agent=claude'], { SIDECAR_BIN_CLAUDE: '' })
  // Мост вёл бы backend=claude → merged.provider → fail «поле provider поддержано только backend=codex».
  assert.equal(run.status, 0, run.stderr)
  const out = JSON.parse(run.stdout)
  assert.equal(out.agent, 'codex')
})

test('next без sidecar-конфига → needs_choice, state-директория не создана', (t) => {
  const { cwd, doc, fake } = repoWithDoc(t)
  const run = call(cwd, fake, ['next', doc])
  assert.equal(run.status, 0, run.stderr)
  const out = JSON.parse(run.stdout)
  assert.equal(out.needs_choice, true)
  assert.ok(Array.isArray(out.candidates))
  assert.ok(!existsSync(join(cwd, '.doc-review')), 'state dir must not be created on needs_choice')
})

test('--profile=codex --save=local: пишет state + .local, agent в stdout; повторный next берёт profile из state', (t) => {
  const { cwd, doc, fake } = repoWithDoc(t)

  // run1 — ISSUES_REMAIN (status остаётся active), profile=codex из флага, save=local.
  const r1 = call(cwd, fake, ['next', doc, '--profile=codex', '--save=local'], { FAKE_REPORT_TEXT: 'VERDICT: ISSUES_REMAIN' })
  assert.equal(r1.status, 0, r1.stderr)
  const o1 = JSON.parse(r1.stdout)
  assert.equal(o1.agent, 'codex')
  assert.equal(o1.verdict, 'ISSUES_REMAIN')
  assert.equal(o1.converged, false)
  assert.ok(o1.saved_path, 'saved_path present on --save')
  assert.ok(existsSync(join(cwd, '.doc-review')), 'state dir created after run')
  const local = JSON.parse(readFileSync(join(cwd, '.claude', 'dev-conventions.local.json'), 'utf8'))
  assert.deepEqual(local, { sidecar: { review: { profile: 'codex' } } })

  // Убираем конфиг полностью: повторный next обязан взять agent из state, а НЕ переспрашивать needs_choice.
  rmSync(join(cwd, '.claude'), { recursive: true, force: true })
  const r2 = call(cwd, fake, ['next', doc], { FAKE_REPORT_TEXT: 'VERDICT: ISSUES_REMAIN' })
  assert.equal(r2.status, 0, r2.stderr)
  const o2 = JSON.parse(r2.stdout)
  assert.notEqual(o2.needs_choice, true, 'resume must not re-read config into needs_choice')
  assert.equal(o2.agent, 'codex')
  assert.equal(o2.iter, 2)
})

test('report без VERDICT дважды → auto_retries=2, verdict=null', (t) => {
  const { cwd, doc, fake } = repoWithDoc(t)
  const run = call(cwd, fake, ['next', doc, '--profile=codex'], { FAKE_REPORT_TEXT: 'Some review text with no verdict line.' })
  assert.equal(run.status, 0, run.stderr)
  const out = JSON.parse(run.stdout)
  assert.equal(out.verdict, null)
  assert.equal(out.auto_retries, 2)
  assert.equal(out.converged, false)
  assert.equal(out.agent, 'codex')
})

test('первый next в git-репо добавляет .doc-review/ в .gitignore; повторный вызов не дублирует', (t) => {
  const { cwd, doc, fake } = repoWithDoc(t)
  const giPath = join(cwd, '.gitignore')
  const occurrences = () =>
    existsSync(giPath)
      ? readFileSync(giPath, 'utf8').split(/\r?\n/).filter((line) => line.trim() === '.doc-review/').length
      : 0

  // Первая инициализация state — .doc-review/ попадает в .gitignore ровно один раз.
  const r1 = call(cwd, fake, ['next', doc, '--profile=codex', '--save=local'], { FAKE_REPORT_TEXT: 'VERDICT: ISSUES_REMAIN' })
  assert.equal(r1.status, 0, r1.stderr)
  assert.equal(occurrences(), 1, '.gitignore must contain .doc-review/ exactly once after first next')

  // Повторный вызов (resume) не дописывает строку заново.
  const r2 = call(cwd, fake, ['next', doc], { FAKE_REPORT_TEXT: 'VERDICT: ISSUES_REMAIN' })
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(occurrences(), 1, 'repeat next must not duplicate the .doc-review/ line')
})

test('U21: stallMin по умолчанию 10, из профиля, закреплён в состоянии прогона', (t) => {
  const config = (stallMin?: number) => ({ sidecar: { profile: 'codex', profiles: { codex: { agent: 'codex', ...(stallMin === undefined ? {} : { stallMin }) } } } })
  const stateOf = (cwd: string) => JSON.parse(readFileSync(join(cwd, '.doc-review', 'x', 'state.json'), 'utf8'))
  const issues = { FAKE_REPORT_TEXT: 'VERDICT: ISSUES_REMAIN' }

  const plain = repoWithConfig(t, config())
  assert.equal(call(plain.cwd, plain.fake, ['next', plain.doc], issues).status, 0)
  assert.equal(stateOf(plain.cwd).stall_min, null)
  assert.equal(stallThresholdMin(stateOf(plain.cwd)), 10)
  assert.equal(stallThresholdMin({}), 10, 'состояние без поля даёт значение по умолчанию')

  const custom = repoWithConfig(t, config(3))
  assert.equal(call(custom.cwd, custom.fake, ['next', custom.doc], issues).status, 0)
  assert.equal(stallThresholdMin(stateOf(custom.cwd)), 3)
  writeFileSync(join(custom.cwd, '.claude', 'dev-conventions.json'), JSON.stringify(config(20)))
  assert.equal(call(custom.cwd, custom.fake, ['next', custom.doc], issues).status, 0)
  assert.equal(stallThresholdMin(stateOf(custom.cwd)), 3, 'правка профиля не меняет порог начатого прогона')
})
