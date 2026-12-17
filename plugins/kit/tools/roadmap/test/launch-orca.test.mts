import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { run as runCli } from '../cli/run.mts'
import { agentKind, sessionPrompt } from '../src/launch-agent.mts'
import { launchSteps } from '../src/launch.mts'
import type { LaunchOptions } from '../src/launch.mts'
import { launchesFile, readLaunches } from '../src/launches.mts'
import { flagValue, git, launchRepo, launchRunner, orcaStub, write } from './support.mts'
import type { RunnerCall } from './support.mts'

const registered = (work: string) => readLaunches(launchesFile(launchRunner().run, work))
const createCall = (calls: RunnerCall[]): RunnerCall | undefined => calls.find(call => call.command === 'orca' && call.args[0] === 'worktree' && call.args[1] === 'create')
const agentCall = (calls: RunnerCall[]): RunnerCall | undefined => calls.find(call => call.command === 'orca' && call.args[0] === 'agent' && call.args[1] === 'launch')
const withOrca = (work: string, options: Partial<LaunchOptions> = {}, orca = orcaStub(work)) => {
  const runner = launchRunner({ orca })
  return { runner, res: launchSteps(work, { roadmap: 'rm', ids: ['1'], run: runner.run, config: { agent: 'claude' }, ...options }) }
}

test('PL-U20: Orca доступна — выбирается Orca с полным набором аргументов', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { runner, res } = withOrca(work)

  assert.equal(res.result, 'ok')
  assert.equal(res.result === 'ok' ? res.backend : undefined, 'orca')
  const args = createCall(runner.calls)?.args ?? []
  assert.equal(flagValue(args, '--repo'), `path:${work}`)
  assert.equal(flagValue(args, '--name'), 'rm-1')
  assert.equal(flagValue(args, '--branch'), 'KEY-1')
  assert.equal(flagValue(args, '--base-branch'), 'origin/trunk')
  assert.equal(args.includes('--agent'), false)
  assert.equal(args.includes('--prompt'), false)
  assert.equal(args.includes('--reference'), false)
  const launched = agentCall(runner.calls)?.args ?? []
  assert.equal(flagValue(launched, '--agent'), 'claude')
  assert.equal(flagValue(launched, '--worktree'), `path:${join(dirname(work), 'orca-rm-1')}`)
  assert.match(flagValue(launched, '--prompt') ?? '', /kit:roadmap/)
  assert.ok(runner.calls.indexOf(createCall(runner.calls) as RunnerCall) < runner.calls.indexOf(agentCall(runner.calls) as RunnerCall))
})

test('PL-U21: Orca нет в PATH — выбирается git', () => {
  const { work } = launchRepo([{ id: '1' }])
  const runner = launchRunner()

  const res = launchSteps(work, { roadmap: 'rm', ids: ['1'], run: runner.run, config: {} })

  assert.equal(res.result === 'ok' ? res.backend : undefined, 'git')
})

test('PL-U22: Orca не отвечает — выбирается git', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { res } = withOrca(work, {}, orcaStub(work, { reachable: false }))

  assert.equal(res.result === 'ok' ? res.backend : undefined, 'git')
})

test('PL-U23: репозиторий не зарегистрирован в Orca — выбирается git', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { res } = withOrca(work, {}, orcaStub(work, { repos: ['/elsewhere'] }))

  assert.equal(res.result === 'ok' ? res.backend : undefined, 'git')
})

test('PL-U24: --backend orca при недоступной Orca — отказ без отката на git', () => {
  const { work } = launchRepo([{ id: '1' }])
  const runner = launchRunner()

  const res = launchSteps(work, { roadmap: 'rm', ids: ['1'], backend: 'orca', run: runner.run, config: { agent: 'claude' } })

  assert.equal(res.result, 'blocked')
  assert.equal(runner.calls.some(call => call.command === 'git' && call.args[0] === 'worktree' && call.args[1] === 'add'), false)
})

test('PL-U28: нет ключа launch.agent при Orca — вопрос пользователю', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { runner, res } = withOrca(work, { config: {} })

  assert.equal(res.result, 'needs-input')
  if (res.result === 'needs-input') {
    assert.match(res.question, /агент/i)
    assert.deepEqual(res.options, ['claude', 'codex', 'opencode2'])
  }
  assert.equal(createCall(runner.calls), undefined)
})

test('PL-U29: ключ launch.agent из файла конфигурации передаётся в --agent', () => {
  const { work } = launchRepo([{ id: '1' }])
  write(work, '.claude/dev-conventions.local.json', JSON.stringify({ launch: { agent: 'codex' } }))
  const runner = launchRunner({ orca: orcaStub(work) })

  const res = launchSteps(work, { roadmap: 'rm', ids: ['1'], run: runner.run })

  assert.equal(res.result, 'ok')
  assert.equal(flagValue(agentCall(runner.calls)?.args ?? [], '--agent'), 'codex')
})

test('PL-U30: промпт для Claude Code и Codex с префиксом kit:', () => {
  for (const agent of ['claude', 'codex']) {
    const prompt = sessionPrompt({ roadmap: 'acd-241', id: '2', agent })

    assert.equal(agentKind(agent), 'prefixed')
    assert.match(prompt, /kit:roadmap/)
    assert.match(prompt, /шаг 2 роадмапа acd-241/)
  }
})

test('PL-U31: промпт для OpenCode без префикса', () => {
  const prompt = sessionPrompt({ roadmap: 'acd-241', id: '2', agent: 'opencode2' })

  assert.equal(agentKind('opencode2'), 'plain')
  assert.match(prompt, /скилл roadmap:/)
  assert.doesNotMatch(prompt, /kit:/)
})

test('PL-U32: в промпт попадает ключ тикета, если он есть', () => {
  assert.match(sessionPrompt({ roadmap: 'rm', id: '2', agent: 'claude', ticket: 'ACD-300', ticketFromLaunch: true }), /ACD-300.*--ticket ACD-300/)
  assert.match(sessionPrompt({ roadmap: 'rm', id: '2', agent: 'claude', ticket: 'ACD-300' }), /Тикет: ACD-300\./)
  assert.doesNotMatch(sessionPrompt({ roadmap: 'rm', id: '2', agent: 'claude' }), /Тикет:/)
  assert.match(sessionPrompt({ roadmap: 'rm', id: '2', agent: 'claude' }), /без тикета.*--no-tracker/)
})

test('PL-U10: ключ из --ticket допускает шаг с Jira: TBD, задаёт ветку и доходит до Orca', () => {
  const { work } = launchRepo([{ id: '2', jira: 'TBD' }])

  const { runner, res } = withOrca(work, { ids: ['2'], tickets: { '2': 'ACD-300' } })

  assert.equal(res.result, 'ok')
  assert.notEqual(git(work, 'branch', '--list', 'ACD-300'), '')
  assert.equal((createCall(runner.calls)?.args ?? []).includes('--reference'), false)
})

test('PL-U40: успешный запуск пишет запись реестра с путём из ответа Orca', () => {
  const { work } = launchRepo([{ id: '1' }])

  const { res } = withOrca(work)

  assert.equal(res.result, 'ok')
  const [entry] = registered(work)
  assert.deepEqual([entry.roadmap, entry.id, entry.branch, entry.backend, entry.path], ['rm', '1', 'KEY-1', 'orca', join(dirname(work), 'orca-rm-1')])
})

test('PL-U41: успешный ответ при Orca содержит по каждому шагу ветку, путь и идентификатор сессии', () => {
  const { work } = launchRepo([{ id: '1' }, { id: '2' }])
  const { res } = withOrca(work, { ids: ['1', '2'] })
  assert.equal(res.result, 'ok')
  if (res.result === 'ok') {
    assert.deepEqual(res.steps.map(step => [step.id, step.branch, step.path, step.backend, step.session]), [
      ['1', 'KEY-1', join(dirname(work), 'orca-rm-1'), 'orca', 's-orca-rm-1'],
      ['2', 'KEY-2', join(dirname(work), 'orca-rm-2'), 'orca', 's-orca-rm-2'],
    ])
  }

  const second = launchRepo([{ id: '1' }, { id: '2' }])
  write(second.work, '.claude/dev-conventions.local.json', JSON.stringify({ launch: { agent: 'claude' } }))
  let out = ''
  runCli(['launch', '1,2', '--roadmap', 'rm', '--text'], { cwd: second.work, out: text => { out += text }, runner: launchRunner({ orca: orcaStub(second.work) }).run })
  assert.match(out, /Бэкенд: orca/)
  for (const id of ['1', '2']) assert.match(out, new RegExp(`Шаг ${id}: ветка KEY-${id}, ${join(dirname(second.work), `orca-rm-${id}`)}, сессия s-orca-rm-${id}`))
})
