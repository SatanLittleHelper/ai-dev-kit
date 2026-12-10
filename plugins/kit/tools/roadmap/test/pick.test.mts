import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { estimateRoadmaps } from '../src/estimate.mts'
import { initRoadmap } from '../src/init.mts'
import { pickStep } from '../src/pick.mts'
import type { Io, StateStep } from '../src/types.mts'
import { GITHUB, commitAll, ghPrs, git, hostRunner, okJson, prBranch, pushAll, read, repoWithOrigin, roadmapMd, stateJson, stepLine, stepState, tempDir, write } from './support.mts'

const STATE = 'docs/feat/roadmap-state.json'
const MD = 'docs/feat/2026-01-01-feat-roadmap.md'
const EST = '1–2д / agent: 0.5–1д'
const NO_PR = hostRunner({ gh: () => okJson([]) }, GITHUB)

function setup(steps: StateStep[], lines: string[], extra: (work: string) => void = () => {}) {
  const { origin, work } = repoWithOrigin()
  write(work, MD, roadmapMd(...lines))
  write(work, STATE, stateJson(steps))
  extra(work)
  commitAll(work, 'init')
  pushAll(work)
  return { origin, work }
}

const current = (work: string): string => git(work, 'branch', '--show-current')
const branches = (work: string): string[] => git(work, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort()
const upstreamOf = (work: string, branch: string): string => git(work, 'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`)
const stateOf = (work: string) => JSON.parse(read(work, STATE)) as { updatedAt: string; steps: StateStep[] }
const pick = (work: string, id: string, options: Partial<Parameters<typeof pickStep>[2]> = {}) => pickStep(work, id, { run: NO_PR.run, env: {}, ...options })
const flowOf = (res: ReturnType<typeof pickStep>): string => (res.result === 'ok' ? String((res as { flowCommand?: string }).flowCommand) : '')
// Io, у которого n-я замена файла падает (n считается с 1), остальные выполняются по-настоящему; onFail вызывается перед сбоем.
const failingRename = (n: number, onFail: () => void = () => {}): Io => { let calls = 0; return { rename: (from, to) => { calls += 1; if (calls === n) { onFail(); throw new Error('сбой замены файла') } renameSync(from, to) } } }
const leftovers = (dir: string): string[] => readdirSync(dir).filter(name => name.endsWith('.tmp'))

test('U44: шаг в работе и заблокированный шаг не выбираются', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  git(work, 'switch', '-q', '-c', 'pr-a1')
  write(work, STATE, stateJson([stepState('A1', { status: 'plan-drafted' }), stepState('A2', { dependsOn: ['A1'] })]))
  commitAll(work, 'pr')
  git(work, 'push', '-q', 'origin', 'pr-a1')
  git(work, 'switch', '-q', 'trunk')
  const before = branches(work)
  const prs = hostRunner({ gh: () => okJson([{ number: 5, title: 'p', headRefName: 'pr-a1', baseRefName: 'trunk', url: 'u', files: [{ path: STATE }] }]) }, GITHUB)

  const inFlight = pick(work, 'A1', { run: prs.run, branch: 'x', stepSlug: 'a1' })
  const blocked = pick(work, 'A2', { run: prs.run, branch: 'y', stepSlug: 'a2' })

  assert.equal(inFlight.result, 'blocked')
  assert.match(inFlight.result === 'blocked' ? inFlight.reason ?? '' : '', /5/)
  assert.equal(blocked.result, 'blocked')
  assert.match(blocked.result === 'blocked' ? blocked.reason ?? '' : '', /A1/)
  assert.equal(current(work), 'trunk')
  assert.deepEqual(branches(work), before)
})

test('I2: готовый шаг берёт ветку от origin/<default> без отслеживания; --branch сильнее ключа', () => {
  const { origin, work } = setup([stepState('A1', { ticket: 'ABC-12' })], [stepLine('A1', { est: EST, jira: 'ABC-12' })])
  const second = repoWithOrigin().work
  git(second, 'remote', 'set-url', 'origin', origin)
  git(second, 'fetch', '-q', 'origin')
  git(second, 'switch', '-q', '-c', 'trunk', 'origin/trunk')
  write(second, 'later.txt', 'x')
  commitAll(second, 'later')
  git(second, 'push', '-q', 'origin', 'trunk')

  const res = pick(work, 'A1', { branch: 'feature-x', stepSlug: 'core' })

  assert.equal(res.result, 'ok')
  assert.equal(current(work), 'feature-x')
  assert.equal(git(work, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'origin/trunk'))
  assert.equal(upstreamOf(work, 'feature-x'), '')
  assert.ok(!branches(work).includes('ABC-12'))
})

test('I3: стековый шаг берёт ветку от PR-блокера', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  git(work, 'switch', '-q', '-c', 'pr-a1')
  write(work, STATE, stateJson([stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'] })]))
  write(work, 'blocker-code.txt', 'x')
  commitAll(work, 'pr')
  git(work, 'push', '-q', 'origin', 'pr-a1')
  git(work, 'switch', '-q', 'trunk')
  const prs = hostRunner({ gh: () => okJson([{ number: 9, title: 'p', headRefName: 'pr-a1', baseRefName: 'trunk', url: 'u', files: [{ path: STATE }] }]) }, GITHUB)

  const res = pick(work, 'A2', { run: prs.run, branch: 'stack-a2', stepSlug: 'a2' })

  assert.equal(res.result, 'ok')
  assert.equal(git(work, 'rev-parse', 'HEAD'), git(work, 'rev-parse', 'origin/pr-a1'))
  assert.ok(existsSync(join(work, 'blocker-code.txt')))
  assert.equal(upstreamOf(work, 'stack-a2'), '')
  const note = String((res as { note?: string }).note)
  assert.ok(note.includes('9') && note.includes('pr-a1'), `в ответе нет номера PR и ветки блокера: ${note}`)
})

test('I4: грязное рабочее дерево отклоняется без побочных действий', () => {
  const { work } = setup([stepState('A1')], [stepLine('A1', { est: EST })])
  write(work, MD, `${read(work, MD)}\nправка`)
  const before = branches(work)

  const res = pick(work, 'A1', { branch: 'b', stepSlug: 's' })

  assert.equal(res.result, 'blocked')
  assert.equal(current(work), 'trunk')
  assert.deepEqual(branches(work), before)
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /рабоч[а-яё]* (?:дерев|каталог)/i)
  assert.ok(read(work, MD).endsWith('правка'))
  assert.equal(git(work, 'stash', 'list'), '')
})

test('I5: имя ветки и слаг папки не выдумываются', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { ticket: 'ABC-7' })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, jira: 'ABC-7' })])
  const before = branches(work)

  const noName = pick(work, 'A1', { stepSlug: 's' })
  const noSlug = pick(work, 'A1', { branch: 'b' })

  assert.equal(noName.result, 'needs-input')
  assert.match(noName.result === 'needs-input' ? noName.question : '', /ветк/i)
  assert.equal(noSlug.result, 'needs-input')
  assert.match(noSlug.result === 'needs-input' ? noSlug.question : '', /слаг/i)
  assert.deepEqual(branches(work), before)
  const byKey = pick(work, 'A2', { stepSlug: 's2' })
  assert.equal(byKey.result, 'ok')
  assert.equal(current(work), 'ABC-7')
})

test('I6: stepFolder заполняется, но не перезаписывается', () => {
  const empty = setup([stepState('A1')], [stepLine('A1', { est: EST })])
  const given = setup([stepState('A2', { stepFolder: 'docs/feat/steps/old/' })], [stepLine('A2', { est: EST })])

  const first = pick(empty.work, 'A1', { branch: 'b1', stepSlug: 'core' })
  const second = pick(given.work, 'A2', { branch: 'b2', stepSlug: 'other' })

  assert.equal(first.result, 'ok')
  assert.equal(second.result, 'ok')
  assert.equal(stateOf(empty.work).steps[0].stepFolder, 'docs/feat/steps/core/')
  assert.notEqual(stateOf(empty.work).updatedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(stateOf(given.work).steps[0].stepFolder, 'docs/feat/steps/old/')
  assert.equal(stateOf(given.work).updatedAt, '2026-01-01T00:00:00.000Z')
  assert.ok(flowOf(second).includes('--step-dir docs/feat/steps/old'), `команда flow не по сохранённой папке: ${flowOf(second)}`)
})

test('I7: другие роадмапы скрываются без следа в коммитах, зависимость читается до скрытия', () => {
  const { work } = setup([stepState('A1', { dependsOn: ['other:B1'] })], [stepLine('A1', { est: EST, depends: ['other:B1'] })], w => {
    write(w, 'docs/other/2026-01-01-other-roadmap.md', roadmapMd(stepLine('B1', { checked: true, est: EST })))
    write(w, 'docs/other/roadmap-state.json', stateJson([stepState('B1', { status: 'closed' })], 'other'))
    write(w, 'docs/notes/readme.md', 'не роадмап')
  })

  const res = pick(work, 'A1', { branch: 'b', stepSlug: 'core' })

  assert.equal(res.result, 'ok')
  assert.equal(existsSync(join(work, 'docs/other')), false)
  assert.equal(existsSync(join(work, 'docs/notes/readme.md')), true)
  assert.equal(git(work, 'status', '--porcelain').split('\n').filter(line => /^.?D/.test(line)).length, 0)
  assert.equal(git(work, 'diff', '--cached', '--name-only'), '')
  git(work, 'sparse-checkout', 'disable')
  assert.equal(existsSync(join(work, 'docs/other/roadmap-state.json')), true)
  assert.equal(git(work, 'diff', 'HEAD', '--', 'docs/other'), '')
  assert.equal(git(work, 'diff', '--name-only', 'HEAD'), STATE)
})

test('I8: пользовательский sparse-checkout не перезаписывается', () => {
  const { work } = setup([stepState('A1')], [stepLine('A1', { est: EST })], w => write(w, 'docs/other/2026-01-01-other-roadmap.md', roadmapMd(stepLine('B1', { est: EST }))))
  git(work, 'sparse-checkout', 'set', '--no-cone', '/*', '!/docs/notes/')
  const before = git(work, 'sparse-checkout', 'list')

  const res = pick(work, 'A1', { branch: 'b', stepSlug: 'core' })

  assert.equal(res.result, 'ok')
  assert.match(JSON.stringify(res), /sparse/i)
  assert.equal(git(work, 'sparse-checkout', 'list'), before)
  assert.equal(existsSync(join(work, 'docs/other')), true)
})

test('U45: команда flow start выводится готовой', () => {
  const run = (id: string, steps: StateStep[], lines: string[]): string => flowOf(pick(setup(steps, lines).work, id, { branch: 'b', stepSlug: 'core' }))

  assert.equal(run('A1', [stepState('A1', { ticket: 'ABC-12' })], [stepLine('A1', { est: EST, jira: 'ABC-12' })]), 'flow start ABC-12 --step-dir docs/feat/steps/core')
  assert.equal(run('ABC-30', [stepState('ABC-30', { ticket: 'ABC-30' })], [stepLine('ABC-30', { est: EST, jira: 'ABC-30' })]), 'flow start ABC-30 --step-dir docs/feat/steps/core')
  assert.equal(run('A2', [stepState('A2')], [stepLine('A2', { est: EST })]), 'flow start A2 --step-dir docs/feat/steps/core --no-tracker')
})

test('U1: для TBD pick возвращает заметку о явном выборе', () => {
  const { work } = setup([stepState('A2')], [stepLine('A2', { est: EST })])
  const response = pick(work, 'A2', { branch: 'a2', stepSlug: 'core' })

  assert.equal(response.result, 'ok')
  if (response.result !== 'ok') return
  assert.equal(response.flowCommand, 'flow start A2 --step-dir docs/feat/steps/core --no-tracker')
  assert.match(response.note ?? '', /Сначала получите явный выбор пользователя/i)
})

test('U2: --ticket сохраняет реальный ключ с подчёркиванием в roadmap и state', () => {
  const { work } = setup([stepState('A2')], [stepLine('A2', { est: EST })])
  const response = pick(work, 'A2', { stepSlug: 'core', ticket: 'TEAM_2-42' })

  assert.equal(response.result, 'ok', JSON.stringify(response))
  assert.equal(current(work), 'TEAM_2-42')
  assert.equal(flowOf(response), 'flow start TEAM_2-42 --step-dir docs/feat/steps/core')
  assert.match(read(work, MD), /A2 — A2 \(Jira: TEAM_2-42\)/)
  assert.equal(stateOf(work).steps[0].ticket, 'TEAM_2-42')
})

test('U3: --ticket не заменяет уже указанный Jira ключ', () => {
  const { work } = setup([stepState('A2', { ticket: 'ABC-7' })], [stepLine('A2', { est: EST, jira: 'ABC-7' })])
  const before = branches(work)
  const markdown = read(work, MD)
  const response = pick(work, 'A2', { branch: 'ABC-42', stepSlug: 'core', ticket: 'ABC-42' })

  assert.equal(response.result, 'blocked')
  assert.deepEqual(branches(work), before)
  assert.equal(read(work, MD), markdown)
  assert.equal(stateOf(work).steps[0].ticket, 'ABC-7')
})

test('U4: --ticket отклоняет недопустимый ключ до создания ветки', () => {
  const { work } = setup([stepState('A2')], [stepLine('A2', { est: EST })])
  const before = branches(work)
  const response = pick(work, 'A2', { branch: 'invalid', stepSlug: 'core', ticket: 'not-a-key' })

  assert.equal(response.result, 'blocked')
  assert.deepEqual(branches(work), before)
  assert.equal(stateOf(work).steps[0].ticket, 'TBD')
})

test('U5: явный TBD запрещает ID fallback к Jira ключу', () => {
  const { work } = setup([stepState('ABC-30')], [stepLine('ABC-30', { est: EST })])
  const response = pick(work, 'ABC-30', { branch: 'a30', stepSlug: 'core' })

  assert.equal(response.result, 'ok')
  assert.equal(flowOf(response), 'flow start ABC-30 --step-dir docs/feat/steps/core --no-tracker')
  assert.match((response as { note?: string }).note ?? '', /Сначала получите явный выбор пользователя/i)
})

test('U6: сбой второй записи восстанавливает roadmap и удаляет ветку', () => {
  const { work } = setup([stepState('A2')], [stepLine('A2', { est: EST })])
  const originalMarkdown = read(work, MD)
  const originalState = read(work, STATE)
  const beforeBranches = branches(work)
  const response = pick(work, 'A2', {
    branch: 'ABC-42', stepSlug: 'core', ticket: 'ABC-42',
    io: failingRename(2, () => assert.match(read(work, MD), /A2 — A2 \(Jira: ABC-42\)/)),
  })

  assert.equal(response.result, 'blocked')
  assert.match(response.result === 'blocked' ? response.reason ?? '' : '', /сбой замены файла/)
  assert.equal(current(work), 'trunk')
  assert.deepEqual(branches(work), beforeBranches)
  assert.equal(read(work, MD), originalMarkdown)
  assert.equal(read(work, STATE), originalState)
  assert.equal(git(work, 'status', '--porcelain'), '')
  assert.deepEqual(leftovers(join(work, 'docs/feat')), [])
})

test('U7: существующий Jira ключ с подчёркиванием остаётся tracked', () => {
  const { work } = setup([stepState('A2', { ticket: 'TEAM_2-42' })], [stepLine('A2', { est: EST, jira: 'TEAM_2-42' })])
  const response = pick(work, 'A2', { stepSlug: 'core' })

  assert.equal(response.result, 'ok')
  assert.equal(current(work), 'TEAM_2-42')
  assert.equal(flowOf(response), 'flow start TEAM_2-42 --step-dir docs/feat/steps/core')
  assert.equal((response as { note?: string }).note, undefined)
})

test('U46: атомарная запись estimate меняет только оценку и сохраняет файл при сбое', () => {
  // estimate: сбой замены не трогает роадмап, успех меняет только тег.
  const root = tempDir()
  const original = `${roadmapMd(stepLine('A1', { est: '5–6д / agent: 1–2д' }), stepLine('A2', { est: EST }))}\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 9–9д | 9–9д |\n| Критический путь | 9–9д | 9–9д |\n| Осталось | 9–9д | 9–9д |\n`
  write(root, MD, original)
  write(root, STATE, stateJson([stepState('A1'), stepState('A2')]))
  const failedEstimate = estimateRoadmaps(root, { slug: 'feat', io: failingRename(1) })
  assert.equal(failedEstimate.result, 'blocked')
  assert.match(JSON.stringify(failedEstimate), /сбой замены файла/)
  assert.equal(read(root, MD), original)
  assert.deepEqual(leftovers(join(root, 'docs/feat')), [])
  assert.equal(estimateRoadmaps(root, { slug: 'feat' }).result, 'ok')
  assert.equal(read(root, MD), original.replace('5–6д / agent: 1–2д', '1–2д / agent: 0.5–1д').replace('| Сумма по шагам | 9–9д | 9–9д |', '| Сумма по шагам | 2–4д | 1–2д |').replace('| Критический путь | 9–9д | 9–9д |', '| Критический путь | 1–2д | 0.5–1д |').replace('| Осталось | 9–9д | 9–9д |', '| Осталось | 2–4д | 1–2д |'))
  assert.deepEqual(leftovers(join(root, 'docs/feat')), [])

})

test('U46: сбой первой записи init не создаёт состояние', () => {
  const first = tempDir()
  write(first, MD, roadmapMd(stepLine('A1', { est: EST })))
  const failedFirst = initRoadmap(first, 'feat', { io: failingRename(1) })
  assert.equal(failedFirst.result, 'blocked')
  assert.match(JSON.stringify(failedFirst), /сбой замены файла/)
  assert.equal(existsSync(join(first, STATE)), false)
  assert.deepEqual(leftovers(join(first, 'docs/feat')), [])
})

test('U46: сбой второй записи init откатывает созданное состояние', () => {
  const second = tempDir()
  const tableMd = `${roadmapMd(stepLine('A1', { est: EST }))}\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 9–9д | 9–9д |\n`
  write(second, MD, tableMd)
  let existedAtFailure = false
  const failedSecond = initRoadmap(second, 'feat', { io: failingRename(2, () => { existedAtFailure = existsSync(join(second, STATE)) }) })
  assert.equal(failedSecond.result, 'blocked')
  assert.match(JSON.stringify(failedSecond), /сбой замены файла/)
  assert.equal(existedAtFailure, true, 'состояние было создано до сбоя второй записи')
  assert.equal(existsSync(join(second, STATE)), false, 'созданное состояние откатилось')
  assert.equal(read(second, MD), tableMd)
  assert.deepEqual(leftovers(join(second, 'docs/feat')), [])
  assert.equal(initRoadmap(second, 'feat').result, 'ok')
  assert.ok(existsSync(join(second, STATE)))
  assert.deepEqual(leftovers(join(second, 'docs/feat')), [])
})

test('U46: pick записывает только папку шага и время обновления', () => {
  const good = setup([stepState('A1'), stepState('A2')], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST })])
  const stateBefore = stateOf(good.work)
  assert.equal(pick(good.work, 'A1', { branch: 'b', stepSlug: 'core' }).result, 'ok')
  const stateAfter = stateOf(good.work)
  assert.notEqual(stateAfter.updatedAt, stateBefore.updatedAt)
  assert.deepEqual(stateAfter, { ...stateBefore, updatedAt: stateAfter.updatedAt, steps: stateBefore.steps.map(s => s.id === 'A1' ? { ...s, stepFolder: 'docs/feat/steps/core/' } : s) })
  assert.deepEqual(leftovers(join(good.work, 'docs/feat')), [])
})

test('U46: pick откатывает создание ветки при сбое записи', () => {
  const bad = setup([stepState('A1')], [stepLine('A1', { est: EST })])
  const originalState = read(bad.work, STATE)
  const failedPick = pick(bad.work, 'A1', { branch: 'b', stepSlug: 'core', io: failingRename(1) })
  assert.equal(failedPick.result, 'blocked')
  assert.match(JSON.stringify(failedPick), /сбой замены файла/)
  assert.equal(current(bad.work), 'trunk')
  assert.ok(!branches(bad.work).includes('b'))
  assert.equal(read(bad.work, STATE), originalState)
  assert.equal(git(bad.work, 'status', '--porcelain'), '')
  assert.deepEqual(leftovers(join(bad.work, 'docs/feat')), [])
})

test('U47: запись состояния не понижает статус и не трогает записи, которые ведёт flow', () => {
  const flowOwned = stepState('A2', { status: 'implemented', stepFolder: 'docs/feat/steps/two/', specPath: 'docs/feat/steps/two/s.md', planPath: 'docs/feat/steps/two/p.md' })
  const { work } = setup([stepState('A1', { status: 'plan-drafted', specPath: 'docs/feat/steps/one/s.md', planPath: 'docs/feat/steps/one/p.md' }), flowOwned], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST })])

  const res = pick(work, 'A1', { branch: 'b', stepSlug: 'one' })
  estimateRoadmaps(work, { slug: 'feat' })

  assert.equal(res.result, 'ok')
  const [a1, a2] = stateOf(work).steps
  assert.deepEqual([a1.status, a1.specPath, a1.planPath, a1.stepFolder], ['plan-drafted', 'docs/feat/steps/one/s.md', 'docs/feat/steps/one/p.md', 'docs/feat/steps/one/'])
  assert.deepEqual(a2, flowOwned)
})

test('Регрессия: pick с совпадающими идентификаторами в двух роадмапах требует --roadmap и выбирает нужный', () => {
  const { work } = setup([stepState('A1')], [stepLine('A1', { est: EST })], w => {
    write(w, 'docs/other/2026-01-01-other-roadmap.md', roadmapMd(stepLine('A1', { est: EST })))
    write(w, 'docs/other/roadmap-state.json', stateJson([stepState('A1')], 'other'))
  })
  const before = branches(work)

  const ambiguous = pick(work, 'A1', { branch: 'b', stepSlug: 'core' })
  const unknown = pick(work, 'A1', { roadmap: 'nope', branch: 'b', stepSlug: 'core' })
  const chosen = pick(work, 'A1', { roadmap: 'feat', branch: 'b', stepSlug: 'core' })

  assert.equal(ambiguous.result, 'blocked')
  assert.match(ambiguous.result === 'blocked' ? ambiguous.reason ?? '' : '', /--roadmap/)
  assert.equal(unknown.result, 'blocked')
  assert.equal(chosen.result, 'ok')
  assert.deepEqual(branches(work), [...before, 'b'].sort())
  assert.equal(stateOf(work).steps[0].stepFolder, 'docs/feat/steps/core/')
  assert.equal(existsSync(join(work, 'docs/other')), false)
})

test('U48 (U10): pick ожидающего шага отказывает с источником и не трогает файлы', () => {
  const { work } = setup([stepState('A1', { blockedBy: ['analyst'] })], [stepLine('A1', { est: EST })])
  const beforeBranches = branches(work)
  const beforeState = read(work, STATE)
  const res = pick(work, 'A1', { branch: 'x', stepSlug: 'a1' })
  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /analyst/)
  assert.deepEqual(branches(work), beforeBranches)
  assert.equal(read(work, STATE), beforeState)
})

test('U49 (U27): pick отказывает, когда база помечает шаг ожидающим', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })])
  const beforeBranches = branches(work)
  const res = pick(work, 'A2', { branch: 'x', stepSlug: 'a2', run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.equal(res.result, 'blocked')
  assert.match(res.result === 'blocked' ? res.reason ?? '' : '', /analyst/)
  assert.deepEqual(branches(work), beforeBranches)
})
