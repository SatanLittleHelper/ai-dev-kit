import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { nodeRun, register } from './flow-guard-opencode/hooks.ts'

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const temp = []
delete process.env.AI_DEV_KIT_SIDECAR
after(() => temp.forEach(dir => rmSync(dir, { recursive: true, force: true })))

const STATUS = { hookSpecificOutput: { additionalContext: 'Задача X, стадия spec' } }
const BLOCK = { decision: 'block', reason: 'стадия не закрыта' }
const DENY = { hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'не закрыты стадии' } }

// Движок под плагином: ответы скриптов задаются по событию, вызовы записываются.
async function plugin(answers = {}, { failIdle = false, parentID } = {}) {
  const calls = []
  const sent = []
  const hooks = {}
  let user = 'm1'
  const run = async (script, event) => {
    calls.push({ script, ...event })
    const answer = answers[script === 'kit-sync.js' ? 'sync' : event.hook_event_name]
    if (answer instanceof Error) throw answer
    return answer
  }
  const ctx = {
    location: { directory: '/project' },
    session: {
      hook: async (name, handler) => {
        if (failIdle && name === 'experimental.idle') throw new Error('unknown hook')
        hooks[name] = handler
      },
      synthetic: async input => sent.push(input),
      context: async () => [{ id: user, type: 'user' }],
      get: async ({ sessionID }) => ({ id: sessionID, parentID }),
    },
    tool: { hook: async (name, handler) => { hooks[name] = handler } },
  }
  await register(ctx, run)
  const context = async (sessionID = 's') => {
    const event = { sessionID, system: [] }
    await hooks.context(event)
    return event.system.map(part => part.text).join('\n')
  }
  const idle = (background = []) => hooks['experimental.idle']({ sessionID: 's', background })
  return { calls, sent, hooks, context, idle, newPrompt: () => { user = 'm2' } }
}

test('сессию субагента в работу не возвращают', async () => {
  const { idle, sent } = await plugin({ Stop: BLOCK }, { parentID: 'main' })
  await idle()
  assert.deepEqual(sent, [])
})

test('U1 статус задачи попадает в контекст', async () => {
  const { context } = await plugin({ SessionStart: STATUS })
  assert.match(await context(), /Задача X/)
})

test('U2 статус считается один раз на сессию', async () => {
  const { context, calls } = await plugin({ SessionStart: STATUS })
  await context()
  assert.match(await context(), /Задача X/)
  assert.equal(calls.filter(call => call.script === 'flow-guard.js').length, 1)
})

test('U3 отказ остановки возвращает агента в работу', async () => {
  const { idle, sent } = await plugin({ Stop: BLOCK })
  await idle()
  assert.deepEqual(sent, [{ sessionID: 's', text: 'стадия не закрыта' }])
})

test('U4 и U5 повторная остановка помечается, новый запрос пользователя сбрасывает признак', async () => {
  const { idle, calls, newPrompt } = await plugin({ Stop: BLOCK })
  await idle()
  await idle()
  newPrompt()
  await idle()
  assert.deepEqual(calls.map(call => call.stop_hook_active), [false, true, false])
})

test('U6 фоновая работа не прерывается', async () => {
  const { idle, calls, sent } = await plugin({ Stop: BLOCK })
  await idle([{ kind: 'subagent', sessionID: 's' }])
  await idle([{ kind: 'shell', sessionID: 's' }])
  assert.deepEqual([calls.length, sent.length], [0, 0])
})

test('U7 push без пройденных стадий отклоняется', async () => {
  const { hooks } = await plugin({ PreToolUse: DENY })
  await assert.rejects(hooks['execute.before']({ tool: 'shell', input: { command: 'git push' } }), /не закрыты стадии/)
})

test('U8 другие инструменты не проверяются', async () => {
  const { hooks, calls } = await plugin({ PreToolUse: DENY })
  await hooks['execute.before']({ tool: 'read', input: { path: 'a' } })
  assert.equal(calls.length, 0)
})

test('U9 сбой проверки разрешает действие', async () => {
  const broken = new Error('сломано')
  const { hooks, context, idle, sent } = await plugin({ SessionStart: broken, Stop: broken, PreToolUse: broken, sync: broken })
  assert.equal(await context(), '')
  await idle()
  await hooks['execute.before']({ tool: 'shell', input: { command: 'git push' } })
  assert.equal(sent.length, 0)
})

test('U10 без experimental.idle остальное работает и агент предупреждён', async () => {
  const { hooks, context } = await plugin({ SessionStart: STATUS }, { failIdle: true })
  assert.ok(hooks['execute.before'])
  assert.match(await context(), /остановка хода не защищена/)
})

test('U12 предупреждение kit-sync попадает в контекст', async () => {
  const { context } = await plugin({ sync: { systemMessage: 'ai-dev-kit: submodule отстал' } })
  assert.match(await context(), /submodule отстал/)
})

test('U13 без проблем контекст не меняется', async () => {
  const { context } = await plugin()
  assert.equal(await context(), '')
})

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'flow-guard-opencode-'))
  temp.push(dir)
  execFileSync('git', ['init', '-q', '-b', 'task-flow-f1', dir])
  mkdirSync(join(dir, '.claude'))
  symlinkSync(KIT, join(dir, '.claude', 'ai-dev-kit'))
  return dir
}

test('OpenCode блокирует push и PR при пропавшей спеке', async () => {
  const dir = project()
  execFileSync(process.execPath, [join(KIT, 'plugins/kit/tools/flow/cli/main.mts'), 'start', 'F1', '--no-tracker'], { cwd: dir })
  const statePath = join(dir, 'tmp', 'flow', 'F1.json'); const state = JSON.parse(readFileSync(statePath, 'utf8'))
  mkdirSync(join(dir, 'docs'), { recursive: true }); const spec = join(dir, 'docs', 'spec.md'); const bytes = 'согласованная спека'; writeFileSync(spec, bytes)
  for (const stage of state.stages) {
    if (stage.name === 'spec') Object.assign(stage, { status: 'done', evidence: 'docs/spec.md', hash: createHash('sha256').update(bytes).digest('hex') })
    else if (stage.name !== 'pr') stage.status = 'done'
  }
  writeFileSync(statePath, JSON.stringify(state)); const handlers = {}
  await register({ location: { directory: dir }, session: { hook: async () => {}, synthetic: async () => {}, context: async () => [] }, tool: { hook: async (name, handler) => { handlers[name] = handler } } }, nodeRun(KIT, dir))
  const commands = ['git push origin task-flow-f1', 'gh pr create --base main']
  for (const command of commands) await handlers['execute.before']({ tool: 'shell', input: { command } })
  rmSync(spec)
  for (const command of commands) await assert.rejects(handlers['execute.before']({ tool: 'shell', input: { command } }), /spec/)
})

test('U11 kit-sync для OpenCode не проверяет плагины чужих агентов', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-sync-opencode-'))
  temp.push(dir)
  execFileSync('git', ['init', '-q', dir])
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, '.gitmodules'), '[submodule ".claude/ai-dev-kit"]\n\tpath = .claude/ai-dev-kit\n')
  writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'kit@ai-dev-kit': true } }))
  writeFileSync(join(dir, 'skills-lock.json'), JSON.stringify({ skills: { 'doc-review': { source: 'SatanLittleHelper/ai-dev-kit' } } }))
  const out = spawnSync(process.execPath, [join(KIT, 'rules/hooks/kit-sync.js'), '--agent', 'opencode'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir, CLAUDE_PROJECT_DIR: dir },
  }).stdout
  assert.match(out, /skills-lock\.json/)
  assert.match(out, /submodule/)
  assert.doesNotMatch(out, /не установлены/)
})

test('I1 настоящий flow-guard отклоняет push и создание PR', async () => {
  const dir = project()
  execFileSync(process.execPath, [join(KIT, 'plugins/kit/tools/flow/cli/main.mts'), 'start', 'F1', '--no-tracker'], { cwd: dir })
  const run = nodeRun(KIT, dir)
  const handlers = {}
  await register({
    location: { directory: dir },
    session: { hook: async () => {}, synthetic: async () => {}, context: async () => [] },
    tool: { hook: async (name, handler) => { handlers[name] = handler } },
  }, run)
  for (const command of ['git push origin task-flow-f1', 'gh pr create --base main']) {
    await assert.rejects(handlers['execute.before']({ tool: 'shell', input: { command } }), /не закрыты стадии/, command)
  }
})

test('B1 U36: настоящий flow-guard при живом ожидании не возвращает агента в работу, без него и при мёртвом маркере возвращает', async () => {
  const dir = project()
  execFileSync(process.execPath, [join(KIT, 'plugins/kit/tools/flow/cli/main.mts'), 'start', 'F1', '--no-tracker'], { cwd: dir })
  const statePath = join(dir, 'tmp', 'flow', 'F1.json')
  const resultFile = join(dir, 'tmp', 'flow', 'F1', 'result.json')
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  writeFileSync(statePath, JSON.stringify({ ...state, session: { stage: 'spec', draft: 'd', target: 't', resultFile, draftHash: 'h', status: 'open', startedAt: '2026-11-23T00:00:00.000Z' } }))
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' })

  // Новая регистрация плагина на каждый вызов: повторную остановку в том же запросе плагин не блокирует.
  const returned = async () => {
    const sent = []
    const handlers = {}
    await register({
      location: { directory: dir },
      session: {
        hook: async (name, handler) => { handlers[name] = handler },
        synthetic: async input => sent.push(input),
        context: async () => [{ id: 'm1', type: 'user' }],
        get: async () => ({}),
      },
      tool: { hook: async () => {} },
    }, nodeRun(KIT, dir))
    await handlers['experimental.idle']({ sessionID: 's', background: [] })
    return sent.length
  }

  try {
    assert.equal(await returned(), 1)

    const started = spawnSync('ps', ['-o', 'lstart=', '-p', String(sleeper.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).stdout.trim()
    mkdirSync(join(dir, 'tmp', 'flow', 'F1'), { recursive: true })
    writeFileSync(join(dir, 'tmp', 'flow', 'F1', 'wait.json'), JSON.stringify({ pid: sleeper.pid, started, target: `show:${resultFile}`, at: '2026-12-16T00:00:00.000Z' }))

    assert.equal(await returned(), 0)

    sleeper.kill()
    await new Promise(resolve => sleeper.once('exit', resolve))
    assert.equal(await returned(), 1)
  } finally {
    sleeper.kill()
  }
})
