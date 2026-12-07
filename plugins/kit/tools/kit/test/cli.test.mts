import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { CC, makeRepo, readJson, write } from './fixtures.mts'
import { dispatch } from '../cli/run.mts'
import { generalHelp, commandHelp } from '../cli/args.mts'
import { renderJson } from '../src/render.mts'
import { validate } from '../src/validate.mts'

const CLI = join(import.meta.dirname, '..', 'cli', 'main.mts')
const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..', '..') // plugins/kit/tools/kit/test → корень репо

const run = (root: string, args: string[] = []) => {
  const r = spawnSync(process.execPath, [CLI, 'registry', 'validate', '--repo-root', root, ...args], { encoding: 'utf8' })
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
}
const parseReport = (r: { code: number; stdout: string; stderr: string }) => {
  try { return JSON.parse(r.stdout) as { ok: boolean; code: number; findings: Array<Record<string, string | undefined>> } }
  catch { return assert.fail(`нет валидного JSON-отчёта CLI (код процесса ${r.code}, stderr: ${r.stderr.slice(0, 160)}…)`) as never }
}

const driftAngularSha = (root: string) => {
  const doc = readJson(root, CC)
  doc.plugins = doc.plugins.map((p: any) => p.name === 'angular-best-practices' ? { ...p, source: { ...p.source, sha: 'f'.repeat(40) } } : p)
  write(root, CC, JSON.stringify(doc)) // два разных ВАЛИДНЫХ 40-hex sha — тот же вход, что I2а/U56
}

test('U55 неизвестная подкоманда и флаг — dispatch на фикстуре даёт код 2 с usage', () => {
  const fixture = makeRepo() // карточка: «диспатч CLI на фикстуре» — без зависимости от реального дерева
  const badCmd = dispatch(['registry', 'verify'], fixture)
  assert.equal(badCmd.code, 2, `stderr: ${badCmd.stderr}`)
  assert.match(badCmd.stderr, /--help/)
  const badFlag = dispatch(['registry', 'validate', '--wat'], fixture)
  assert.equal(badFlag.code, 2, `stderr: ${badFlag.stderr}`)
  assert.match(badFlag.stderr, /неизвестный флаг|--wat/)
  assert.match(badFlag.stderr, /--help/, 'сообщение об ошибке обязано нести указатель на справку') // карточка: «код 2 с usage»
})

test('U56 верхнеуровневые поля на паритете; структура находки на дрейфе (вход I2а)', () => {
  const ok = renderJson(validate(makeRepo()))
  const pos = (field: string) => ok.indexOf(`"${field}"`)
  assert.ok(pos('ok') >= 0 && pos('code') > pos('ok') && pos('findings') > pos('code'), `порядок верхних полей сломан: ${ok}`)
  const drift = renderJson(validate(makeRepo(driftAngularSha)))
  assert.deepEqual(Object.keys(JSON.parse(drift).findings[0]), ['check', 'channel', 'message', 'expected', 'actual'])
})

test('I1 реальный репозиторий даёт паритет (без --repo-root, cwd = корень репо)', () => {
  const r = spawnSync(process.execPath, [CLI, 'registry', 'validate'], { cwd: REPO_ROOT, encoding: 'utf8' })
  assert.equal(r.status, 0, `код процесса ${r.status}; stdout: ${JSON.stringify(r.stdout).slice(0, 200)}; stderr: ${JSON.stringify(r.stderr).slice(0, 200)}`)
  const report = parseReport({ code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr })
  assert.equal(report.ok, true)
  assert.deepEqual(report.findings, [])
})

test('I2 коды процесса: (а) дрейф sha → 1 с expected/actual, (б) нет канала → 2, (в) неподдерживаемый setup.sh → 2', () => {
  const a = run(makeRepo(driftAngularSha))
  const ja = parseReport(a)
  assert.equal(a.code, 1)
  assert.equal(ja.findings[0].check, 'parity-claude', `ожидалась находка parity-claude: ${JSON.stringify(ja.findings)}`)
  assert.ok(ja.findings[0].expected && ja.findings[0].actual && ja.findings[0].expected !== ja.findings[0].actual, `нет обоих значений sha в находке: ${JSON.stringify(ja.findings[0])}`)
  const b = run(makeRepo(r => rmSync(join(r, 'opencode.jsonc'))))
  assert.equal(b.code, 2)
  assert.match(b.stdout + b.stderr, /opencode\.jsonc не найден/, 'код 2 обязан различать ОТСУТСТВИЕ файла, а не только имя')
  const c = run(makeRepo(r => write(r, 'setup.sh', '#!/usr/bin/env bash\nBASE_PLUGINS=((\n')))
  assert.equal(c.code, 2)
  assert.match(c.stdout + c.stderr, /BASE_PLUGINS/, 'диагностика обязана указывать на присваивание')
  assert.match(c.stdout + c.stderr, /присваивание|не найден|не разобран/, 'код 2 обязан содержать причину разбора, а не только имя переменной')
  for (const append of ['BASE_PLUGINS+=(ghost)', 'if true; then BASE_PLUGINS+=(ghost); fi']) {
    const d = run(makeRepo(r => write(r, 'setup.sh', `#!/usr/bin/env bash\nBASE_PLUGINS=(kit quick-actions pr-flow)\n${append}\n`)))
    assert.equal(d.code, 2)
    assert.match(d.stdout + d.stderr, /строка 3.*операция/, 'диагностика обязана указывать на операцию записи в BASE_PLUGINS')
  }
  // префиксные формы объявления (экспорт/локальные) — поддерживаемое единственное присваивание
  for (const prefix of ['export ', 'declare -a ', 'readonly ']) {
    const e = run(makeRepo(r => write(r, 'setup.sh', `#!/usr/bin/env bash\n${prefix}BASE_PLUGINS=(kit quick-actions pr-flow)\nnode "$SUBMODULE_PATH/plugins/kit/tools/kit/cli/main.mts" install --bootstrap --agents claude\n`)))
    assert.equal(e.code, 0, `форма «${prefix}BASE_PLUGINS=(…)» обязана поддерживаться: ${e.stdout}${e.stderr}`)
  }
  // префикс не оправдание записи в середине составной строки
  const g = run(makeRepo(r => write(r, 'setup.sh', '#!/usr/bin/env bash\nBASE_PLUGINS=(kit quick-actions pr-flow)\ntrue; export BASE_PLUGINS=(ghost)\n')))
  assert.equal(g.code, 2)
  assert.match(g.stdout + g.stderr, /строка 3/, 'составная строка с присваиванием после ; обязана отваливаться кодом 2 с указанием строки')
})

test('I3 --text и JSON согласованы на фикстуре с несколькими секциями (сверка в обе стороны)', () => {
  const root = makeRepo(r => {
    write(r, CC, JSON.stringify({ name: 'ai-dev-kit', plugins: [] })) // parity-claude: недостающие
    write(r, 'setup.sh', '#!/usr/bin/env bash\nBASE_PLUGINS=(kit ghost-mod)\n') // parity-setup: missing + extra
  })
  const plain = run(root)
  const text = run(root, ['--text'])
  assert.equal(plain.code, text.code)
  const fromJson = [...new Set<string>(parseReport(plain).findings.map((f: any) => f.check))].sort()
  const fromText = [...new Set<string>([...text.stdout.matchAll(/^([a-z][a-z-]*): /gm)].map(m => m[1]))].sort()
  assert.ok(fromJson.length >= 2, `мало секций для сверки: ${JSON.stringify(fromJson)}`)
  assert.deepEqual(fromText, fromJson, '--text и JSON расходятся по набору кодов секций')
})

test('C2-U1 без команды — общая справка в stdout и код 2', () => {
  const r = dispatch([], makeRepo())
  assert.equal(r.code, 2)
  for (const c of ['install', 'status', 'doctor', 'update', 'adapters', 'registry validate', 'generate'])
    assert.match(r.stdout, new RegExp(c))
  assert.match(r.stdout, /0.*1.*2/); assert.match(r.stdout, /--help/)
})
test('C2-U2 --help — та же справка, код 0', () => {
  const h = dispatch(['--help'], makeRepo())
  assert.equal(h.code, 0); assert.equal(h.stdout, generalHelp())
})
test('C2-U3 неизвестная команда — строка с именем и --help, код 2, без простыни', () => {
  const r = dispatch(['frobnicate'], makeRepo())
  assert.equal(r.code, 2); assert.match(r.stderr, /frobnicate/); assert.match(r.stderr, /--help/)
  assert.ok(r.stderr.length < 200 && !r.stderr.includes('registry validate'))
})
test('C2-U4 --help команды — свои флаги, код 0', () => {
  assert.equal(dispatch(['doctor', '--help'], makeRepo()).code, 0)
  assert.match(commandHelp('doctor'), /--agents/); assert.match(commandHelp('install'), /--no-buttons|--dry-run/)
  assert.equal(dispatch(['install', '--help'], makeRepo()).stdout.includes('--from-sha'), false)
})
test('C2-U5 флаг другой команды не проходит, код 2', () => {
  const r = dispatch(['generate', '--agents', 'claude'], makeRepo())
  assert.equal(r.code, 2); assert.match(r.stderr, /--agents/); assert.match(r.stderr, /generate/)
})
test('C2-U6 флаг без значения — код 2, install ничего не пишет', () => {
  const r = dispatch(['install', '--agents'], makeRepo())
  assert.equal(r.code, 2); assert.match(r.stderr, /--agents/); assert.match(r.stderr, /--help/)
})
