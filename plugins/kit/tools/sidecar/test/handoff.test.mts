import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { tmp } from './helpers.mts'

const cli = fileURLToPath(new URL('../src/review/cli.mts', import.meta.url))
const MISSING = '/nonexistent/sidecar-bin'
const env = { ...process.env, SIDECAR_BIN_CODEX: MISSING, SIDECAR_BIN_CLAUDE: MISSING, SIDECAR_BIN_OPENCODE: MISSING }
const ISSUES = '- **Severity**: high\n- **Location**: раздел 1\n\nVERDICT: ISSUES_REMAIN\n'
const CLEAN = 'VERDICT: NO_MAJOR_ISSUES\n'

function repo(t: TestContext) {
  const cwd = tmp('sidecar-handoff')
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(join(cwd, 'docs'), { recursive: true })
  writeFileSync(join(cwd, 'docs', 'x.md'), '# Doc')
  const call = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' })
  const json = (...args: string[]) => {
    const run = call(...args)
    assert.equal(run.status, 0, run.stderr)
    return JSON.parse(run.stdout)
  }
  const next = (...flags: string[]) => json('next', 'docs/x.md', ...flags)
  const report = (path: string, text: string) => writeFileSync(join(cwd, path), text)
  const read = (path: string) => readFileSync(join(cwd, path), 'utf8')
  return { cwd, call, json, next, report, read }
}

test('U8: первый вызов возвращает задание', (t) => {
  const r = repo(t)
  const out = r.next()
  assert.deepEqual([out.handoff, out.agent, out.iter], [true, 'subagent', 1])
  assert.match(r.read(out.prompt_path), /docs\/x\.md/)
  assert.ok(!existsSync(join(r.cwd, out.report_path)))
})

test('U9: повторный вызов без отчёта не тратит итерацию', (t) => {
  const r = repo(t)
  const first = r.next()
  assert.deepEqual(r.next(), first)
  assert.deepEqual(r.next(), first)
})

test('U10: готовый отчёт даёт обычный результат', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, ISSUES)
  const out = r.next()
  assert.deepEqual([out.verdict, out.converged, out.blocking_count, out.iter, out.agent], ['ISSUES_REMAIN', false, 1, 1, 'subagent'])
})

test('U11: отчёт без вердикта запрашивается заново', (t) => {
  const r = repo(t)
  const first = r.next()
  r.report(first.report_path, 'Сначала дочитаю.')
  const again = r.next()
  assert.deepEqual([again.handoff, again.iter], [true, 1])
  assert.match(r.read(again.prompt_path), /without a VERDICT line/)
  assert.notEqual(again.report_path, first.report_path)
  assert.ok(!existsSync(join(r.cwd, again.report_path)))
  assert.equal(r.read(first.report_path), 'Сначала дочитаю.')
})

test('U12: после лимита повторов возвращается verdict=null', (t) => {
  const r = repo(t)
  let out = r.next()
  for (let attempt = 0; attempt < 3; attempt++) {
    r.report(out.report_path, 'без вердикта')
    out = r.next()
  }
  assert.deepEqual([out.handoff, out.verdict, out.auto_retries], [undefined, null, 2])
})

test('U13: отчёт по старой версии документа отбрасывается, даже опоздавший', (t) => {
  const r = repo(t)
  const first = r.next()
  writeFileSync(join(r.cwd, 'docs', 'x.md'), '# Doc v2')
  r.report(first.report_path, CLEAN)
  const second = r.next()
  assert.deepEqual([second.handoff, second.iter, second.converged], [true, 1, undefined])
  assert.notEqual(second.report_path, first.report_path)
  r.report(first.report_path, CLEAN)
  assert.deepEqual(r.next(), second)
})

test('U14: --background не создаёт фоновую задачу', (t) => {
  const r = repo(t)
  const task = r.next('--background')
  assert.equal(task.handoff, true)
  r.report(task.report_path, CLEAN)
  assert.equal(r.next('--background').verdict, 'NO_MAJOR_ISSUES')
  assert.ok(!existsSync(join(r.cwd, task.state_dir, 'active-job.json')))
})

test('U15: новая итерация требует решения по прошлым замечаниям', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, ISSUES)
  r.next()
  const run = r.call('next', 'docs/x.md', '--background')
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /record the response/)
  assert.ok(!existsSync(join(r.cwd, '.doc-review', 'x', 'iter-2-prompt.md')))
})

test('U16: полный цикл доходит до сходимости', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, ISSUES)
  r.next()
  r.json('record-iteration', 'docs/x.md', '--note=исправил раздел 1')
  const second = r.next('--background')
  assert.equal(second.iter, 2)
  r.report(second.report_path, CLEAN)
  const out = r.next('--background')
  assert.deepEqual([out.iter, out.converged], [2, true])
  const finished = r.json('finish', 'docs/x.md', '--reason=converged')
  assert.equal(finished.state.status, 'converged')
  assert.match(r.read(finished.summary_path), /agent=subagent/)
})

for (const [type, lens] of [['plan', /\*\*implementation plan\*\*/], ['test-plan', /\*\*test plan\*\*/], ['design', /\*\*design doc\*\*/]] as const) {
  test(`U17: промпт второй итерации самодостаточен (${type})`, (t) => {
    const r = repo(t)
    r.report(r.next(`--type=${type}`).report_path, ISSUES)
    r.next()
    r.json('record-iteration', 'docs/x.md', '--note=исправил раздел X')
    const prompt = r.read(r.next().prompt_path)
    assert.match(prompt, lens)
    assert.match(prompt, /iter-1-report\.md/)
    assert.match(prompt, /исправил раздел X/)
    assert.match(prompt, /Verify that each previous critical\/high finding is fixed/)
    assert.doesNotMatch(prompt, /in your context/)
  })
}

test('принятый сходящийся вердикт читается повторно, пока петля не закрыта', (t) => {
  const r = repo(t)
  r.report(r.next().report_path, CLEAN)
  const first = r.next()
  assert.deepEqual(r.next('--background'), first)
})

test('смена --type или --focus выдаёт новое задание, старый отчёт не принимается', (t) => {
  const r = repo(t)
  const first = r.next('--type=design')
  r.report(first.report_path, CLEAN)
  const second = r.next('--type=plan')
  assert.equal(second.handoff, true)
  assert.notEqual(second.report_path, first.report_path)
  r.report(second.report_path, CLEAN)
  assert.equal(r.next('--focus=другое').handoff, true)
})

test('тест-план: новые замечания только по изменённому тексту, прошлая версия приложена', (t) => {
  const r = repo(t)
  r.report(r.next('--type=test-plan').report_path, ISSUES)
  r.next()
  r.json('record-iteration', 'docs/x.md', '--note=исправил')
  writeFileSync(join(r.cwd, 'docs', 'x.md'), '# Doc v2')
  const task = r.next()
  const prompt = r.read(task.prompt_path)
  assert.match(prompt, /iter-1-doc\.md/)
  assert.match(prompt, /only on text that differs/)
  assert.equal(r.read(join(task.state_dir, 'iter-1-doc.md')), '# Doc')
})
