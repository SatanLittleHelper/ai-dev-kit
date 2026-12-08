import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { run } from '../cli/run.mts'
import { BUG_STAGE_NAMES } from '../src/stages.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { initTestRepository, readStateFile, seed, stageOf, tempRoot, writeEvidence } from './support.mts'

const KEY = 'ABC-42'
const URL = 'https://jira.example.com/browse/ABC-42'
const PR = 'https://git.example.com/team/app/pulls/7'
const COMMENT = 'Проверил: ошибка уже исправлена, перепроверьте на свежей сборке.'

const diagnosis = (decision: string, comment = COMMENT): string => [
  '# Диагноз', '', '## Симптом', 'Поле не сохраняется после перехода.', '', '## Причина', 'Старый код терял значение.',
  '', '## Воспроизведение', 'На текущей ветке не повторяется.', '', '## Не проверено', 'Боевой стенд.',
  '', '## Регрессионный тест', 'Значение поля переживает переход.', '', '## Решение', decision,
  ...(comment ? ['', '## Комментарий в Jira', comment] : []), '',
].join('\n')

const reply = (fields: Record<string, unknown>, code = 0) => ({
  code,
  stdout: JSON.stringify({ key: KEY, url: URL, ...fields }),
  stderr: code ? 'Сбой Jira' : '',
})

function setup({ isBug = true, start = ['start', KEY] } = {}) {
  const root = tempRoot()
  initTestRepository(root)
  seedRules(root)
  const calls: string[] = []
  const comments: string[] = []
  const transitions: (string | undefined)[] = []
  const jira = { comment: () => reply({ result: 'commented' }), testing: () => reply({ status: 'transitioned', issueStatus: 'Тестирование' }) }
  const { runners, calls: runnerCalls } = stubRunners({ result: { decision: 'approved' } })

  const cli = (...args: string[]) => {
    let output = ''
    run(args, {
      cwd: root,
      out: text => { output = text },
      runners,
      prLookup: () => ({ state: 'open', merged: false, headRef: 'main', fromFork: false, url: PR }),
      jiraTransition: (_root, _key, _noDryRun, _instance, target) => {
        calls.push(`transition:${target ?? 'in-progress'}`)
        transitions.push(target)
        if (target === 'testing') return jira.testing()
        if (target === 'review') return reply({ status: 'transitioned', issueStatus: 'Ревью' })
        return reply({ status: 'transitioned', issueStatus: 'В работе', isBug })
      },
      jiraComment: (_root, _key, file) => {
        calls.push('comment')
        comments.push(readFileSync(file, 'utf8').trim())
        return jira.comment()
      },
    })
    return JSON.parse(output)
  }

  const draft = (content: string) => {
    const path = join(root, 'tmp', 'drafts', 'abc-42-diagnosis.md')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return path
  }

  cli(...start)

  const approve = (decision: string) => {
    if (cli('status').current === 'in-progress') cli('next')
    draft(diagnosis(decision))
    cli('submit')
    return cli('wait')
  }

  const closeToPr = () => {
    for (const stage of ['implement', 'simplify', 'check', 'local-test']) {
      if (stage === 'implement') cli('next')
      cli('done', stage, '--evidence', writeEvidence(root, KEY, stage))
    }
    cli('submit')
    cli('wait')
  }

  return { root, cli, draft, approve, closeToPr, calls, comments, transitions, jira, runnerCalls }
}

const skippedBetween = (status: { stages: { name: string; status: string }[] }) =>
  status.stages.filter(stage => ['plan', 'implement', 'simplify', 'check', 'local-test', 'review', 'pr'].includes(stage.name)).every(stage => stage.status === 'skipped')

test('U1: тип-баг из перехода переключает на путь бага за одно обращение', () => {
  const { cli, calls } = setup()
  assert.equal(cli('next').current, 'diagnosis')
  const status = cli('status')
  assert.equal(status.type, 'bug')
  assert.deepEqual(status.stages.map((stage: { name: string }) => stage.name), [...BUG_STAGE_NAMES])
  assert.deepEqual(calls, ['transition:in-progress'])
})

test('U2: другой тип оставляет прежние стадии', () => {
  const { cli } = setup({ isBug: false })
  const status = cli('next')
  assert.equal(status.current, 'spec')
  assert.ok(!status.stages.some((stage: { name: string }) => ['diagnosis', 'handoff'].includes(stage.name)))
})

test('U4/U5: явный тип действует без Jira и при пропущенной in-progress', () => {
  assert.equal(setup({ start: ['start', KEY, '--no-tracker', '--type', 'bug'] }).cli('status').current, 'diagnosis')
  const { cli, calls } = setup({ start: ['start', KEY, '--type', 'bug'] })
  assert.equal(cli('skip', 'in-progress', '--reason', 'без Jira').current, 'diagnosis')
  assert.deepEqual(calls, [])
  assert.equal(setup({ start: ['start', KEY, '--type', 'task'] }).cli('next').current, 'spec')
})

test('U6: начатая раньше задача читается без изменений', () => {
  const { root, cli } = setup()
  seed(root, 'OLD-1', [{ name: 'ticket', status: 'done', evidence: 'OLD-1' }])
  assert.equal(cli('status', '--task', 'OLD-1').result, 'ok')
})

test('U7–U10: диагноз без одного решения или обязательного комментария отклоняется', () => {
  const { cli, draft } = setup()
  cli('next')
  for (const [content, reason] of [
    [diagnosis('пока неясно'), /fix, test-only, no-code, need-info/],
    [diagnosis('fix или no-code'), /fix, test-only, no-code, need-info/],
    [diagnosis('no-code', ''), /Комментарий в Jira/],
    [diagnosis('need-info', ''), /Комментарий в Jira/],
  ] as const) {
    draft(content)
    const response = cli('validate')
    assert.equal(response.result, 'blocked')
    assert.match(response.reason, reason)
  }
  draft(diagnosis('`fix`', ''))
  assert.equal(cli('validate').result, 'ok')
})

test('U11: диагноз согласуется в Plannotator без ревью и лежит в tmp', () => {
  const { root, cli, draft, runnerCalls } = setup()
  cli('next')
  const path = draft(diagnosis('fix'))
  assert.equal(cli('submit').result, 'pending')
  assert.equal(runnerCalls.plannotator[0].draft, path)
  assert.equal(runnerCalls.review.length, 0)
  assert.equal(cli('status').current, 'diagnosis')
  assert.equal(cli('wait').result, 'approved')
  assert.equal(cli('status').current, 'plan')
  assert.equal(stageOf(readStateFile(root, KEY), 'diagnosis')?.evidence, `tmp/flow/${KEY}/diagnosis.md`)
})

test('U12: пакет диагноза задаёт порядок разбора', () => {
  const { cli } = setup()
  cli('next')
  const text = cli('next').package.instructions.join('\n')
  const order = [/дату создания/, /путь данных/, /временем мерджей/, /на текущем main/, /старый код/, /удалите/].map(pattern => text.search(pattern))
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
  assert.ok(order.every(index => index >= 0))
})

test('U13/U14: пропуск плана начинает реализацию inline по диагнозу', () => {
  const { cli, approve } = setup()
  approve('fix')
  cli('skip', 'plan', '--reason', 'правка в одну строку')
  const response = cli('next')
  assert.equal(response.agentPackage.method, 'inline')
  const text = response.agentPackage.instructions.join('\n')
  assert.match(text, /diagnosis\.md/)
  assert.match(text, /падающий/)
})

test('U15/U16: test-only требует красный тест и доходит до pr без handoff', () => {
  const { cli, approve, closeToPr, transitions } = setup()
  approve('test-only')
  cli('skip', 'plan', '--reason', 'только тест')
  assert.match(cli('next').agentPackage.instructions.join('\n'), /сломайте код/)
  closeToPr()
  const done = cli('done', 'pr', '--evidence', PR)
  assert.equal(done.completed, true)
  assert.deepEqual(transitions, [undefined, 'review'])
  assert.equal(done.stages.at(-1).status, 'skipped')
})

test('U17/U18: no-code и need-info пропускают всё до handoff', () => {
  for (const decision of ['no-code', 'need-info']) {
    const { cli, approve } = setup()
    approve(decision)
    const status = cli('status')
    assert.equal(status.current, 'handoff')
    assert.ok(skippedBetween(status))
  }
})

test('U19: restart diagnosis возвращает все стадии', () => {
  const { root, cli, approve } = setup()
  approve('need-info')
  cli('next')
  const status = cli('restart', 'diagnosis', '--reason', 'автор ответил')
  assert.equal(status.current, 'diagnosis')
  assert.ok(status.stages.slice(2).every((stage: { status: string }) => stage.status === 'pending'))
  assert.equal(existsSync(join(root, 'tmp', 'flow', KEY, 'diagnosis.md')), false)
  assert.equal(readStateFile(root, KEY).decision, undefined)
})

test('сброс плана после fix не возвращает handoff', () => {
  const { root, cli, approve } = setup()
  approve('fix')
  cli('restart', 'plan', '--reason', 'другой подход')
  assert.equal(stageOf(readStateFile(root, KEY), 'handoff')?.status, 'skipped')
})

test('U20: no-code публикует комментарий и переводит в тестирование', () => {
  const { cli, approve, calls, comments, transitions } = setup()
  approve('no-code')
  const response = cli('next')
  assert.equal(response.completed, true)
  assert.deepEqual(comments, [COMMENT])
  assert.deepEqual(calls.slice(1), ['comment', 'transition:testing'])
  assert.equal(transitions.at(-1), 'testing')
})

test('U21: need-info только комментирует и не повторяет вопрос', () => {
  const { cli, approve, calls, comments } = setup()
  approve('need-info')
  const response = cli('next')
  assert.equal(response.current, 'handoff')
  assert.match(response.instruction, /restart diagnosis/)
  assert.equal(cli('next').current, 'handoff')
  assert.deepEqual(comments, [COMMENT])
  assert.deepEqual(calls.slice(1), ['comment'])
})

test('U22: повтор после сбоя перехода не дублирует комментарий', () => {
  const { cli, approve, comments, jira } = setup()
  approve('no-code')
  const ok = jira.testing
  jira.testing = () => reply({}, 1)
  assert.equal(cli('next').result, 'blocked')
  jira.testing = ok
  assert.equal(cli('next').completed, true)
  assert.equal(comments.length, 1)
})

test('U23: неподтверждённая публикация не повторяется сама', () => {
  const { cli, approve, comments, jira } = setup()
  approve('no-code')
  const ok = jira.comment
  jira.comment = () => reply({}, 5)
  assert.equal(cli('next').result, 'blocked')
  jira.comment = ok
  const again = cli('next')
  assert.match(again.reason, /--comment-posted/)
  assert.equal(comments.length, 1)
  assert.equal(cli('next', '--comment-posted').completed, true)
  assert.equal(comments.length, 1)
})

test('U23: явный --comment-missing публикует заново', () => {
  const { cli, approve, comments, jira } = setup()
  approve('no-code')
  const ok = jira.comment
  jira.comment = () => reply({}, 5)
  cli('next')
  jira.comment = ok
  assert.equal(cli('next', '--comment-missing').completed, true)
  assert.equal(comments.length, 2)
})

test('U23: --comment-posted без неизвестного исхода не пропускает комментарий', () => {
  const { cli, approve, comments } = setup()
  approve('no-code')
  assert.equal(cli('next', '--comment-posted').result, 'blocked')
  assert.equal(comments.length, 0)
})

test('пропущенный без согласования диагноз не даёт начать реализацию без вопроса', () => {
  const { cli } = setup()
  cli('next')
  cli('skip', 'diagnosis', '--reason', 'и так ясно')
  cli('skip', 'plan', '--reason', 'мелочь')
  assert.equal(cli('next').result, 'needs-input')
})

test('смена решения в согласованном диагнозе требует согласовать заново', () => {
  const { root, cli, approve } = setup()
  approve('fix')
  writeFileSync(join(root, 'tmp', 'flow', KEY, 'diagnosis.md'), diagnosis('test-only'))
  assert.equal(cli('status').current, 'diagnosis')
})

test('решение берётся только точным значением, пустой комментарий и Markdown-список отклоняются', () => {
  const { cli, draft } = setup()
  cli('next')
  for (const content of [diagnosis('Не выбираем no-code'), diagnosis('no-code', '').trimEnd() + '\n\n## Комментарий в Jira', diagnosis('no-code', '- пункт списка')]) {
    draft(content)
    assert.equal(cli('validate').result, 'blocked', content)
  }
})

test('задача, начатая до обновления, не меняет маршрут', () => {
  const { root, cli, calls } = setup()
  const state = seed(root, KEY, [{ name: 'ticket', status: 'done', evidence: KEY }])
  writeFileSync(join(root, 'tmp', 'flow', `${KEY}.json`), JSON.stringify({ ...state, tracker: 'jira' }))
  assert.equal(cli('next', '--task', KEY).current, 'spec')
  assert.equal(calls.length, 1)
})

test('флаги комментария на in-progress не трогают Jira', () => {
  const { cli, calls } = setup()
  assert.equal(cli('next', '--comment-posted').result, 'blocked')
  assert.deepEqual(calls, [])
})

test('U24: задача без Jira завершает handoff без обращения к ней', () => {
  const { cli, approve, calls } = setup({ start: ['start', KEY, '--no-tracker', '--type', 'bug'] })
  approve('no-code')
  assert.equal(cli('next').completed, true)
  assert.deepEqual(calls, [])
})
