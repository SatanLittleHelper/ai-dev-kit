import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmp } from './helpers.mts'
import { LOCAL_CONFIG_FILE, PROJECT_CONFIG_FILE } from '../src/config.mts'
import { resolveProfile, saveChoice, type Candidate, type Resolution } from '../src/profiles.mts'

// Availability всех трёх бинарей эмулируем env-override'ом на node: тесты не зависят
// от установленных CLI (см. binPath / backendAvailable в src/adapters/index.mts).
process.env.SIDECAR_BIN_CODEX = process.execPath
process.env.SIDECAR_BIN_CLAUDE = process.execPath
process.env.SIDECAR_BIN_OPENCODE = process.execPath

// Пустая строка проекта = «файла нет» (иначе '' — битый JSON). Falsy значит не писать.
const setup = (project?: string, local?: string) => {
  const cwd = tmp(); mkdirSync(join(cwd, '.claude'), { recursive: true })
  if (project) writeFileSync(join(cwd, PROJECT_CONFIG_FILE), project)
  if (local) writeFileSync(join(cwd, LOCAL_CONFIG_FILE), local)
  return cwd
}

const needsChoice = (r: Resolution): Candidate[] => {
  assert.equal(r.needsChoice, true)
  if (!r.needsChoice) throw new Error('unreachable')
  return r.candidates
}
const resolved = (r: Resolution) => {
  assert.equal(r.needsChoice, false)
  if (r.needsChoice) throw new Error('unreachable')
  return r.profile
}

test('пустой конфиг — needs_choice с доступными кандидатами', () => {
  const r = resolveProfile({ cwd: setup(''), role: 'review', flags: {} })
  const candidates = needsChoice(r)
  assert.ok(candidates.some((c) => c.agent === 'codex'))
  assert.ok(candidates.some((c) => c.agent === 'claude'))
  assert.ok(candidates.some((c) => c.agent === 'opencode'))
})

test('legacy codex-блок в needs_choice даёт hint миграции и не используется', () => {
  const r = resolveProfile({ cwd: setup('{"codex":{"profile":"x"}}'), role: 'review', flags: {} })
  assert.equal(r.needsChoice, true)
  if (r.needsChoice) assert.match(r.hint!, /sidecar/)
})

test('цепочка: флаги > role > глобальный sidecar.profile', () => {
  // глобальный sidecar.profile выбирает профиль
  const g = resolved(resolveProfile({
    cwd: setup('{"sidecar":{"profile":"myclaude","profiles":{"myclaude":{"agent":"claude","model":"m-global","effort":"low","timeoutMin":5}}}}'),
    role: 'review', flags: {},
  }))
  assert.equal(g.profile, 'myclaude'); assert.equal(g.model, 'm-global'); assert.equal(g.effort, 'low'); assert.equal(g.timeoutMin, 5)

  // role-level переопределяет глобальный
  const r = resolved(resolveProfile({
    cwd: setup('{"sidecar":{"profile":"codex","review":{"profile":"mycodex"},"profiles":{"mycodex":{"agent":"codex","model":"m-role","effort":"high","timeoutMin":7}}}}'),
    role: 'review', flags: {},
  }))
  assert.equal(r.profile, 'mycodex'); assert.equal(r.model, 'm-role'); assert.equal(r.effort, 'high'); assert.equal(r.timeoutMin, 7)

  // флаги переопределяют role-level
  const f = resolved(resolveProfile({
    cwd: setup('{"sidecar":{"review":{"profile":"mycodex","model":"from-role","effort":"medium"},"profiles":{"mycodex":{"agent":"codex","model":"m-merged"}}}}'),
    role: 'review', flags: { profile: 'mycodex', model: 'from-flag', effort: 'xhigh', backend: 'codex' },
  }))
  assert.equal(f.profile, 'mycodex'); assert.equal(f.model, 'from-flag'); assert.equal(f.effort, 'xhigh'); assert.equal(f.timeoutMin, null)
})

test('placeholder YOUR- не предлагается; envKey не выставлен — кандидат виден, но start упадёт (проверка в prepare)', () => {
  const cfg = '{"sidecar":{"profiles":{'
    + '"ph":{"agent":"codex","model":"YOUR-model"},'
    + '"noenv":{"agent":"codex","model":"gpt-x","provider":{"baseUrl":"https://example.test","envKey":"SIDECAR_TEST_UNSET_ENVKEY"}}'
    + '}}}'
  const cwd = setup(cfg)
  const candidates = needsChoice(resolveProfile({ cwd, role: 'review', flags: {} }))
  assert.ok(!candidates.some((c) => c.profile === 'ph'), 'placeholder-профиль не должен предлагаться')
  assert.ok(candidates.some((c) => c.profile === 'noenv'), 'профиль с envKey виден в кандидатах')
  assert.throws(
    () => resolveProfile({ cwd, role: 'review', flags: { profile: 'noenv' } }),
    /SIDECAR_TEST_UNSET_ENVKEY/,
  )
})

test('role.agent без profile даёт встроенный агент с его дефолтами', () => {
  const r = resolved(resolveProfile({ cwd: setup('{"sidecar":{"review":{"agent":"opencode"}}}'), role: 'review', flags: {} }))
  assert.equal(r.agent, 'opencode'); assert.equal(r.model, null); assert.equal(r.effort, 'medium')
})

test('role-тuning не протекает в чужой профиль (--profile другой, чем role.profile)', () => {
  const r = resolved(resolveProfile({
    cwd: setup('{"sidecar":{"review":{"profile":"a","model":"review-model","effort":"high","timeoutMin":99},"profiles":{'
      + '"a":{"agent":"claude"},"b":{"agent":"claude","model":"b-model","effort":"low"}}}}'),
    role: 'review', flags: { profile: 'b' },
  }))
  assert.equal(r.profile, 'b'); assert.equal(r.model, 'b-model'); assert.equal(r.effort, 'low'); assert.equal(r.timeoutMin, null)
})

test('неизвестный профиль — ошибка со списком известных', () => {
  const cwd = setup('{"sidecar":{"profiles":{"known":{"agent":"claude"}}}}')
  assert.throws(
    () => resolveProfile({ cwd, role: 'review', flags: { profile: 'nope' } }),
    /unknown profile "nope"[\s\S]*known:[\s\S]*codex[\s\S]*known/,
  )
})

test('saveChoice local: создаёт .local с минимальным ключом, проект не тронут', () => {
  const cwd = setup('{"ticketPrefix":"T"}')
  const file = saveChoice({ cwd, scope: 'local', role: 'review', name: 'claude' })
  assert.equal(file, join(cwd, LOCAL_CONFIG_FILE))
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { sidecar: { review: { profile: 'claude' } } })
  assert.equal(readFileSync(join(cwd, PROJECT_CONFIG_FILE), 'utf8'), '{"ticketPrefix":"T"}')
})

test('saveChoice project: дописывает в существующий файл, поверх не перетирает структуру', () => {
  const cwd = setup('{"ticketPrefix":"T","sidecar":{"implement":{"profile":"old"}}}')
  const file = saveChoice({ cwd, scope: 'project', role: 'review', name: 'claude' })
  assert.equal(file, join(cwd, PROJECT_CONFIG_FILE))
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(saved.ticketPrefix, 'T')
  assert.equal(saved.sidecar.implement.profile, 'old')
  assert.equal(saved.sidecar.review.profile, 'claude')
})

const MISSING = '/nonexistent/sidecar-bin'
const CODEX_MISSING = { message: /codex.*недоступен/, hint: /@openai\/codex/ }

// Подменяет наличие CLI на время одного вызова; installed — какие оставить установленными.
function withBins<T>(installed: string[], run: () => T): T {
  const keys = ['CODEX', 'CLAUDE', 'OPENCODE']
  const saved = keys.map((key) => process.env[`SIDECAR_BIN_${key}`])
  for (const key of keys) process.env[`SIDECAR_BIN_${key}`] = installed.includes(key.toLowerCase()) ? process.execPath : MISSING
  try {
    return run()
  } finally {
    keys.forEach((key, index) => { process.env[`SIDECAR_BIN_${key}`] = saved[index] })
  }
}

const review = (project: string, flags: Record<string, string | boolean> = {}) =>
  resolveProfile({ cwd: setup(project), role: 'review', flags })

test('U1: субагент выбирается конфигом и флагом при установленных CLI', () => {
  assert.equal(resolved(review('{"sidecar":{"profile":"codex","review":{"agent":"subagent"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"profile":"subagent"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"profile":"subagent","agent":"codex"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"profile":"codex"}}', { profile: 'subagent' })).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"agent":"subagent"}}}')).agent, 'subagent')
  assert.equal(resolved(review('{"sidecar":{"review":{"agent":"codex"}}}', { profile: 'subagent' })).agent, 'subagent')
})

test('U2: настроенный codex без единого CLI заменяется субагентом', () => {
  assert.equal(withBins([], () => resolved(review('{"sidecar":{"profile":"codex"}}'))).agent, 'subagent')
})

test('U3: без настройки и без CLI субагент вместо needs_choice', () => {
  assert.equal(withBins([], () => resolved(review(''))).agent, 'subagent')
})

test('U4: при другом установленном CLI отсутствующий codex — ошибка с подсказкой', () => {
  withBins(['claude'], () => assert.throws(() => review('{"sidecar":{"profile":"codex"}}'), CODEX_MISSING))
})

test('U5: CLI из флага не подменяется субагентом', () => {
  withBins([], () => {
    assert.throws(() => review('', { profile: 'codex' }), CODEX_MISSING)
    assert.throws(() => review('', { backend: 'codex' }), CODEX_MISSING)
    assert.throws(() => review('{"sidecar":{"review":{"agent":"subagent"}}}', { profile: 'codex' }), CODEX_MISSING)
  })
})

test('U6: implement start с субагентом отклоняется без создания состояния', () => {
  const cwd = setup('{"sidecar":{"implement":{"agent":"subagent"}}}')
  writeFileSync(join(cwd, 'plan.md'), '# План')
  const cli = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
  const run = spawnSync(process.execPath, [cli, 'implement', 'start', 'plan.md'], { cwd, encoding: 'utf8' })
  assert.notEqual(run.status, 0)
  assert.match(run.stderr, /только для review/)
  assert.ok(!existsSync(join(cwd, '.sidecar-implement')))
})

test('U7: без CLI implement по-прежнему требует codex', () => {
  withBins([], () => assert.throws(
    () => resolveProfile({ cwd: setup('{"sidecar":{"profile":"codex"}}'), role: 'implement', flags: {} }),
    CODEX_MISSING,
  ))
})

test('--backend=codex не подменяется профилем codex с agent=subagent', () => {
  const config = '{"sidecar":{"profiles":{"codex":{"agent":"subagent"}}}}'
  withBins([], () => assert.throws(() => review(config, { backend: 'codex' }), CODEX_MISSING))
})

test('U22: некорректный stallMin даёт ошибку конфигурации', () => {
  for (const raw of [0, -1, 2.5, 'abc']) {
    const cwd = setup(JSON.stringify({ sidecar: { profile: 'oc', profiles: { oc: { agent: 'opencode', model: 'p/m', stallMin: raw } } } }))
    assert.throws(
      () => resolveProfile({ cwd, role: 'review', flags: {} }),
      (error: Error) => error.message === `stallMin must be a positive integer (minutes); got ${raw}`,
    )
  }
})
