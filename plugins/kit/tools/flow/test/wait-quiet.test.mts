import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { guard } from '../src/guard.mts'
import type { ReviewHandoff, ReviewOutcome, ReviewPending, Runners } from '../src/runners.mts'
import { ReviewUnavailable } from '../src/runners.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import type { WaitOptions } from '../src/wait.mts'
import { claim, markerPath, readAwaiting, readMarker, writeAwaiting } from '../src/waiting.mts'
import type { Probe } from '../src/waiting.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import type { StubOptions } from './runners-support.mts'
import { begin, readStateFile, tempRoot } from './support.mts'

const SPEC = '# Спека\n\nОписание поведения команды wait на русском языке.'
const NOW = new Date(2026, 11, 16)
const CONVERGED: ReviewOutcome = { iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'review.md', atCap: false }
const FEEDBACK: ReviewOutcome = { iter: 1, max: 3, verdict: 'ISSUES_REMAIN', converged: false, blocking: 2, reportPath: 'review.md', atCap: false }
const HANDOFF: ReviewHandoff = { handoff: true, agent: 'subagent', iter: 1, promptPath: 'prompt.md', reportPath: 'review.md' }
const ALIVE: Probe = { alive: () => true, started: pid => `S${pid}` }
const stall = (period: number): ReviewPending => ({ pending: true, instruction: 'Сообщите пользователю: процесс молчит.', period })

type Answer = ReviewOutcome | ReviewHandoff | ReviewPending | null
type Reply = { result: string; reason?: string; instruction?: string; backgroundReview?: boolean }

const resultOf = (root: string): string => readStateFile(root, 'A2').session!.resultFile
const approve = (file: string): void => writeFileSync(file, JSON.stringify({ decision: 'approved' }))
// Виртуальные часы с явным таймаутом: цикл, не получивший нужного поведения, заканчивается ответом pending,
// а тест видит проверяемое утверждение о результате, а не зависание или исключение помощника.
const virtual = (inner: (ms: number) => void = () => {}) => {
  let clock = 0
  return { timeoutMs: 600_000, time: () => clock, sleep: (ms: number) => { clock += ms; inner(ms) } }
}
const wait = (root: string, runners: Runners | undefined, extra: Partial<WaitOptions> = {}): Reply =>
  waitForDecision({ root, id: 'A2', runners, now: NOW, sleep: () => {}, probe: ALIVE, parentPid: () => 4321, ...extra }) as Reply

function draftIn(root: string): string {
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, SPEC)
  return draft
}

// Показ открыт после синхронного ревью.
function submitted(options: StubOptions = {}) {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  draftIn(root)
  const { runners } = stubRunners({ review: [CONVERGED, CONVERGED], ...options })
  submitDraft({ root, cwd: root, id: 'A2', runners, now: NOW })
  return { root, runners }
}

// Фоновое ревью идёт; ответы sidecar подставляет wait.
function reviewing(answer: (call: number) => Answer, options: StubOptions = {}) {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const draft = draftIn(root)
  const { runners } = stubRunners(options)
  let calls = 0
  runners.review.start = () => 'job-1'
  runners.review.wait = () => answer(calls++)
  assert.equal(submitDraft({ root, cwd: root, id: 'A2', runners, now: NOW }).result, 'pending')
  return { root, runners, draft, calls: () => calls }
}

test('B1 U1: без таймаута ждёт файл решения и держит маркер', () => {
  const { root } = submitted({})
  const file = resultOf(root)
  let sleeps = 0
  let target: string | undefined

  const response = wait(root, undefined, {
    sleep: () => {
      sleeps += 1
      target ??= readMarker(root, 'A2')?.target
      if (sleeps === 100) approve(file)
    },
  })

  assert.equal(response.result, 'approved')
  assert.ok(sleeps >= 100)
  assert.equal(target, `show:${file}`)
  assert.equal(readMarker(root, 'A2'), null)
})

test('B1 U2: явный таймаут возвращает pending с пометкой', () => {
  const { root } = submitted({})
  let clock = 0

  const response = wait(root, undefined, { timeoutMs: 600, time: () => clock, sleep: ms => { clock += ms } })

  assert.equal(response.result, 'pending')
  assert.match(response.instruction ?? '', /таймаут, а не решение/i)
})

test('B1 U3: нулевой таймаут проверяет один раз', () => {
  const { root } = submitted({})
  let sleeps = 0

  const response = wait(root, undefined, { timeoutMs: 0, sleep: () => { sleeps += 1 } })

  assert.deepEqual([response.result, sleeps], ['pending', 0])
})

test('B1 U4: форматы решений не меняются', () => {
  const cases: [object | string, string][] = [
    [{ decision: 'approved' }, 'approved'],
    [{ decision: 'annotated', feedback: 'Уточните.', annotationCount: 1 }, 'annotated'],
    [{ decision: 'dismissed' }, 'dismissed'],
    [{ decision: 'annotated', feedback: 'User reviewed the document and has no feedback.', nothingToSend: true }, 'needs-input'],
    ['{ не json', 'blocked'],
  ]
  for (const [result, expected] of cases) {
    const { root } = submitted({ result })

    assert.equal(wait(root, undefined).result, expected, JSON.stringify(result))
  }
})

test('B1 U5: ревью закончилось и открыло показ — тот же вызов ждёт решения', () => {
  const { root, runners } = reviewing(() => CONVERGED)
  runners.plannotator.start = () => {}
  let sleeps = 0

  const response = wait(root, runners, { sleep: () => { sleeps += 1; if (sleeps === 3) approve(resultOf(root)) } })

  assert.equal(response.result, 'approved')
  assert.ok(sleeps >= 3)
})

test('B1 U6: замечания ревью и handoff возвращаются агенту', () => {
  const feedback = reviewing(() => FEEDBACK)
  assert.equal(wait(feedback.root, feedback.runners).result, 'review-feedback')

  const handoff = reviewing(() => HANDOFF)
  assert.equal(wait(handoff.root, handoff.runners).result, 'review-handoff')
})

test('B1 U7: недоступное ревью и изменённый черновик дают blocked', () => {
  const unavailable = reviewing(() => { throw new ReviewUnavailable('нет сайдкара') })
  const first = wait(unavailable.root, unavailable.runners)
  assert.equal(first.result, 'blocked')
  assert.match(first.reason ?? '', /недоступно/)

  const changed = reviewing(() => CONVERGED)
  writeFileSync(changed.draft, `${SPEC}\nПравка после запуска ревью.`)
  const second = wait(changed.root, changed.runners)
  assert.equal(second.result, 'blocked')
  assert.match(second.reason ?? '', /изменился/)
})

test('B1 U8: показ пропущен по настройке — возвращается approved', () => {
  const { root, runners } = reviewing(() => CONVERGED)
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), JSON.stringify({ documents: { skipPlannotator: { spec: true } } }))

  assert.equal(wait(root, runners).result, 'approved')
})

test('B1 U9: файл замещённого показа не применяется к текущему', () => {
  const { root } = submitted({})
  const old = resultOf(root)
  let replaced = false

  const response = wait(root, undefined, {
    sleep: () => {
      if (replaced) return
      replaced = true
      const state = readStateFile(root, 'A2')
      writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify({ ...state, session: { ...state.session, resultFile: join(root, 'tmp', 'new-result.json') } }))
      approve(old)
    },
  })

  assert.equal(response.result, 'blocked')
  assert.match(response.reason ?? '', /сменилась/)
})

test('B1 U10: решение текущего показа не уступает закрытию сессии', () => {
  const { root } = submitted({})
  const state = readStateFile(root, 'A2')
  writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify({ ...state, session: { ...state.session, status: 'closed' } }))
  writeFileSync(resultOf(root), JSON.stringify({ decision: 'annotated', feedback: 'Правки.' }))

  assert.notEqual(wait(root, undefined).result, 'blocked')
})

test('B1 U16: повторный stall того же периода не возвращает flow wait', () => {
  const answers = [stall(100), stall(100), stall(100), stall(200)]
  const { root, runners, calls } = reviewing(call => answers[call] ?? null)
  writeAwaiting(root, 'A2', { job: 'job-1', period: 100 })

  const response = wait(root, runners)

  assert.equal(response.result, 'pending')
  assert.equal(calls(), 4)
  assert.deepEqual(readAwaiting(root, 'A2'), { job: 'job-1', period: 200 })
})

test('B1 U17: первый stall возвращается через flow wait', () => {
  const { root, runners } = reviewing(() => stall(100))

  const response = wait(root, runners)

  assert.equal(response.result, 'pending')
  assert.equal(response.backgroundReview, true)
  assert.match(response.instruction ?? '', /молчит/)
  assert.match(response.instruction ?? '', /повторите flow wait/)
  assert.deepEqual(readAwaiting(root, 'A2'), { job: 'job-1', period: 100 })
})

test('B1 U18: после «ждать» следующий вызов продолжает без нового предупреждения', () => {
  let seen: unknown = 'не проверено'
  const answers: Answer[] = [stall(100), stall(100), CONVERGED]
  const holder: { root?: string } = {}
  const { root, runners } = reviewing(call => {
    if (call === 0) seen = readAwaiting(holder.root!, 'A2')
    return answers[call] ?? CONVERGED
  }, { result: { decision: 'approved' } })
  holder.root = root
  writeAwaiting(root, 'A2', { job: 'job-1', period: 100 })

  const response = wait(root, runners)

  assert.equal(response.result, 'approved')
  assert.equal(seen, null)
})

test('B1 U24: при переходе ревью → показ ожидание не пропадает для guard, маркер меняет цель', () => {
  const { root, runners } = reviewing(() => CONVERGED)
  const seen: Record<string, string> = {}
  const markers: Record<string, { target?: string; transition?: { from: string } }> = {}
  const stopAt = (label: string): void => {
    const answer = guard({ root, event: 'stop', branch: 'task-a2', probe: ALIVE })
    seen[label] = `${answer.decision}:${answer.message ?? ''}`
    const marker = readMarker(root, 'A2')
    markers[label] = { target: marker?.target, transition: marker?.transition }
  }
  // Момент публикации нового состояния: submitDraft уже начал переход, показ ещё не записан.
  // Второй flow wait (другой pid) в этот момент отклоняется и маркер первого не заменяет.
  let concurrent: boolean | undefined
  runners.plannotator.start = () => {
    stopAt('opening')
    concurrent = claim(root, 'A2', 'show:other', ALIVE, 7777).ok
  }

  wait(root, runners, {
    // Показ уже записан в состоянии, цель маркера ещё прежняя.
    afterSubmit: () => stopAt('published'),
    sleep: () => { stopAt('showing'); writeFileSync(resultOf(root), JSON.stringify({ decision: 'dismissed' })) },
  })

  assert.equal(concurrent, false)
  assert.equal(seen.opening, 'allow:')
  assert.equal(markers.opening?.target, 'review:job-1')
  assert.equal(markers.opening?.transition?.from, 'review:job-1')
  assert.equal(seen.published, 'allow:')
  assert.equal(markers.published?.target, 'review:job-1')
  assert.equal(seen.showing, 'allow:')
  assert.match(markers.showing?.target ?? '', /^show:/)
  assert.equal(markers.showing?.transition, undefined)
})

test('B1 U25: второй flow wait на ту же цель отклоняется', () => {
  const { root } = submitted({})
  mkdirSync(join(root, 'tmp', 'flow', 'A2'), { recursive: true })
  writeFileSync(markerPath(root, 'A2'), JSON.stringify({ pid: 9999, started: 'S9999', target: `show:${resultOf(root)}`, at: '2026-12-16T00:00:00.000Z' }))

  const response = wait(root, undefined, virtual())

  assert.equal(response.result, 'blocked')
  assert.match(response.reason ?? '', /уже идёт/)
  assert.equal(readMarker(root, 'A2')?.pid, 9999)
})

test('B1 U33: показ исчез или заменён во время ожидания — blocked, маркер снят', () => {
  const mutations: [string, (state: Record<string, any>, root: string) => void][] = [
    ['сессия исчезла', state => { delete state.session }],
    ['сессия заменена', (state, root) => { state.session = { ...state.session, resultFile: join(root, 'tmp', 'other.json') } }],
    ['сессия закрыта без файла решения', state => { state.session = { ...state.session, status: 'closed' } }],
  ]
  for (const [name, mutate] of mutations) {
    const { root } = submitted({})
    let sleeps = 0

    const response = wait(root, undefined, virtual(() => {
      sleeps += 1
      if (sleeps !== 1) return
      const state = readStateFile(root, 'A2') as Record<string, any>
      mutate(state, root)
      writeFileSync(join(root, 'tmp', 'flow', 'A2.json'), JSON.stringify(state))
    }))

    assert.equal(response.result, 'blocked', name)
    assert.match(response.reason ?? '', /прервано/, name)
    assert.equal(readMarker(root, 'A2'), null, name)
  }
})

test('B1 U34: живой родитель и неизменная цель — ожидание продолжается', () => {
  const { root } = submitted({})
  const file = resultOf(root)
  let sleeps = 0
  let checks = 0

  const response = wait(root, undefined, {
    parentPid: () => { checks += 1; return 4321 },
    sleep: () => { sleeps += 1; if (sleeps === 100) approve(file) },
  })

  assert.equal(response.result, 'approved')
  assert.ok(checks >= 100)
})
