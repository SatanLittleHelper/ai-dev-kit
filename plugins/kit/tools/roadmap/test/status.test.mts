import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estimateRoadmaps } from '../src/estimate.mts'
import { statusOf } from '../src/status.mts'
import { validateRoadmaps } from '../src/validate.mts'
import type { StateStep } from '../src/types.mts'
import { FORGE, GITHUB, commitAll, ghPrs, git, hostRunner, okJson, prBranch, pushAll, repoWithOrigin, roadmapMd, stateJson, stepLine, stepState, write } from './support.mts'
import type { Pr } from './support.mts'

const STATE = 'docs/feat/roadmap-state.json'
const MD = 'docs/feat/2026-01-01-feat-roadmap.md'
const EST = '1–2д / agent: 0.5–1д'
const FORGEJO_ENV = { FORGEJO_TOKEN: 'x' }

// Репозиторий с настоящим origin (основная ветка trunk) и роадмапом feat.
function setup(steps: StateStep[], lines: string[], extra: (work: string) => void = () => {}) {
  const { origin, work } = repoWithOrigin()
  write(work, MD, roadmapMd(...lines))
  write(work, STATE, stateJson(steps))
  extra(work)
  commitAll(work, 'init')
  pushAll(work)
  return { origin, work }
}

const forgejoPrs = (prs: Pr[]) => (args: string[]) => {
  if (!args.some(arg => arg.endsWith('forgejo/cli/main.mts'))) return { code: 1, stdout: '', stderr: 'не CLI Forgejo' }
  if (args.includes('files')) return okJson(prs.find(p => String(p.number) === args[args.length - 1])?.files ?? [STATE])
  return okJson(prs.map(p => ({ number: p.number, title: `PR ${p.number}`, headRef: p.head, baseRef: p.base ?? 'trunk', url: `https://forge.example/o/r/pulls/${p.number}` })))
}

const stepIn = (res: ReturnType<typeof statusOf>, id: string, slug = 'feat') => (res.result === 'ok' ? res.roadmaps.find(r => r.slug === slug)?.steps.find(s => s.id === id) : undefined)

test('U19: межроадмапная зависимость: папки нет — выполнена', () => {
  const { work } = setup([stepState('A1', { dependsOn: ['other:B1'] })], [stepLine('A1', { est: EST, depends: ['other:B1'] })])

  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })

  assert.equal(stepIn(res, 'A1')?.status, 'ready')
  assert.deepEqual(validateRoadmaps(work, 'feat'), [])
})

test('U20: межроадмапная зависимость: нет состояния — решает чекбокс', () => {
  for (const checked of [true, false]) {
    const { work } = setup([stepState('A1', { dependsOn: ['other:B1'] })], [stepLine('A1', { est: EST, depends: ['other:B1'] })], w => write(w, 'docs/other/2026-01-01-other-roadmap.md', roadmapMd(stepLine('B1', { checked, est: EST }))))

    const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })

    assert.equal(stepIn(res, 'A1')?.status, checked ? 'ready' : 'blocked', `status, checked=${checked}`)
    assert.deepEqual(validateRoadmaps(work, 'feat'), [], `validate, checked=${checked}`)
    if (!checked) assert.deepEqual(stepIn(res, 'A1')?.waitingFor, ['other:B1'])
  }
})

test('U21: межроадмапная зависимость: состояние есть, решает статус шага, а не чекбокс', () => {
  const { work } = setup([stepState('A1', { dependsOn: ['other:B1'] }), stepState('A2', { dependsOn: ['other:B2'] })], [stepLine('A1', { est: EST, depends: ['other:B1'] }), stepLine('A2', { est: EST, depends: ['other:B2'] })], w => {
    write(w, 'docs/other/2026-01-01-other-roadmap.md', roadmapMd(stepLine('B1', { est: EST }), stepLine('B2', { checked: true, est: EST })))
    write(w, 'docs/other/roadmap-state.json', stateJson([stepState('B1', { status: 'closed' }), stepState('B2', { status: 'implemented' })], 'other'))
  })

  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })

  assert.equal(stepIn(res, 'A1')?.status, 'ready')
  assert.equal(stepIn(res, 'A2')?.status, 'blocked')
  assert.deepEqual(stepIn(res, 'A2')?.waitingFor, ['other:B2'])
  assert.deepEqual(validateRoadmaps(work, 'feat').filter(p => /битая/.test(p.message)), [])
})

test('U23: без слага обходятся все роадмапы', () => {
  const stale = '\n## Оценка\n\n| Показатель | Вручную | С агентом |\n|---|---|---|\n| Сумма по шагам | 9–9д | 9–9д |\n| Критический путь | 9–9д | 9–9д |\n| Осталось | 9–9д | 9–9д |\n'
  const { work } = repoWithOrigin()
  write(work, 'docs/one/2026-01-01-one-roadmap.md', roadmapMd(stepLine('A1', { est: '1–9д / agent: 1–8д' })) + stale)
  write(work, 'docs/one/roadmap-state.json', stateJson([stepState('A1', { estimate: { manual: { min: 1, max: 9 }, agent: { min: 1, max: 8 }, basis: 'initial', actualDays: null } })], 'one'))
  write(work, 'docs/two/2026-01-01-two-roadmap.md', roadmapMd(stepLine('B1', { est: '3–3д / agent: 1–1д' })) + stale)
  write(work, 'docs/two/roadmap-state.json', stateJson([stepState('B1')], 'two'))
  commitAll(work, 'init')
  pushAll(work)

  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })

  assert.equal(stepIn(res, 'A1', 'one')?.status, 'ready')
  assert.equal(stepIn(res, 'B1', 'two')?.status, 'ready')
  const validate = validateRoadmaps(work)
  const check = estimateRoadmaps(work, { check: true })
  assert.deepEqual(validate.map(p => [p.slug, p.step]).sort(), [['one', 'A1'], ['two', 'B1']])
  assert.equal(check.result, 'blocked')
  const checked = check.result === 'blocked' ? check.problems ?? [] : []
  assert.ok(checked.some(p => p.slug === 'one' && /Сумма/.test(p.message)))
  assert.ok(checked.some(p => p.slug === 'two' && /Сумма/.test(p.message)) && checked.some(p => p.slug === 'two' && p.step === 'B1'))
})

test('U35: шаги делятся на закрытый, готовый и заблокированный', () => {
  const { work } = setup([stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'] }), stepState('A3', { dependsOn: ['A2'] })], [stepLine('A1', { checked: true, est: EST }), stepLine('A2', { est: EST, depends: ['A1'] }), stepLine('A3', { est: EST, depends: ['A2'] })])

  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })

  assert.deepEqual(['A1', 'A2', 'A3'].map(id => stepIn(res, id)?.status), ['closed', 'ready', 'blocked'])
  assert.deepEqual(stepIn(res, 'A3')?.waitingFor, ['A2'])
})

for (const provider of ['gh', 'forgejo'] as const) {
  const handlers = (prs: Pr[]) => provider === 'gh' ? { gh: ghPrs(prs) } : { node: forgejoPrs(prs) }
  const env = provider === 'gh' ? {} : FORGEJO_ENV
  const remote = provider === 'gh' ? GITHUB : FORGE
  const all = (...ids: string[]) => (closed: string[], progress: Record<string, StateStep['status']> = {}): StateStep[] => ids.map(id => stepState(id, { dependsOn: DEPS[id] ?? [], status: closed.includes(id) ? 'closed' : progress[id] ?? 'not-started' }))
  const DEPS: Record<string, string[]> = { A3: ['A1', 'A2'], B: ['A1', 'A2'], C: ['A1'] }

  test(`U36 [${provider}]: шаг, изменённый в открытом PR, помечается как в работе`, () => {
    const { origin, work } = setup([stepState('A1'), stepState('A2')], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST })])
    prBranch(work, 'pr-one', [stepState('A1', { status: 'spec-validated' }), stepState('A2')])
    prBranch(work, 'pr-two', [stepState('A1'), stepState('A2', { specPath: 'docs/feat/steps/a2/spec.md' })])

    const res = statusOf(work, { run: hostRunner(handlers([{ number: 11, head: 'pr-one' }, { number: 12, head: 'pr-two' }]), remote).run, env })

    assert.deepEqual([stepIn(res, 'A1')?.status, stepIn(res, 'A1')?.pr?.number, stepIn(res, 'A1')?.pr?.status], ['in-flight', 11, 'spec-validated'])
    assert.deepEqual([stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.pr?.number, stepIn(res, 'A2')?.pr?.status, stepIn(res, 'A2')?.pr?.specPath], ['in-flight', 12, 'not-started', 'docs/feat/steps/a2/spec.md'])
  })

  test(`U37 [${provider}]: PR без изменений состояния роадмапа игнорируются и не читаются`, () => {
    const { origin, work } = setup([stepState('A1')], [stepLine('A1', { est: EST })])
    git(work, 'switch', '-q', '-c', 'code-only', 'trunk')
    write(work, 'src/x.ts', 'export {}')
    write(work, MD, `${roadmapMd(stepLine('A1', { est: EST }))}\nправка текста\n`)
    commitAll(work, 'code and markdown')
    git(work, 'push', '-q', 'origin', 'code-only')
    git(work, 'switch', '-q', 'trunk')
    const hosts = hostRunner(handlers([{ number: 21, head: 'code-only', files: ['src/x.ts', 'docs/feat/2026-01-01-feat-roadmap.md'] }]), remote)

    const res = statusOf(work, { run: hosts.run, env })

    assert.equal(stepIn(res, 'A1')?.status, 'ready')
    assert.ok(hosts.calls.filter(c => c.command === 'git').every(c => !c.args.join(' ').includes('code-only')), 'ветка PR без файла состояния не читалась')
  })

  test(`U38 [${provider}]: зависимость, закрытая только в PR, не считается выполненной на основной ветке`, () => {
    const { origin, work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
    prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'] })])

    const res = statusOf(work, { run: hostRunner(handlers([{ number: 31, head: 'pr-a1' }]), remote).run, env })

    assert.deepEqual([stepIn(res, 'A1')?.status, stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.base], ['in-flight', 'stackable', { branch: 'pr-a1', pr: 31 }])
    assert.deepEqual(stepIn(res, 'A2')?.waitingFor, ['A1'])
  })

  test(`U39 [${provider}]: стековый шаг с двумя блокерами: один PR и цепочка PR`, () => {
    const make = all('A1', 'A2', 'A3')
    const { origin, work } = setup(make([]), [stepLine('A1', { est: EST }), stepLine('A2', { est: EST }), stepLine('A3', { est: EST, depends: ['A1', 'A2'] })])
    prBranch(work, 'pr-both', make(['A1', 'A2']))
    prBranch(work, 'pr-a1', make(['A1']))
    prBranch(work, 'pr-a2', make(['A1', 'A2']), 'pr-a1')

    const single = statusOf(work, { run: hostRunner(handlers([{ number: 41, head: 'pr-both' }]), remote).run, env })
    const chain = statusOf(work, { run: hostRunner(handlers([{ number: 42, head: 'pr-a1' }, { number: 43, head: 'pr-a2', base: 'pr-a1' }]), remote).run, env })

    assert.deepEqual(stepIn(single, 'A3')?.base, { branch: 'pr-both', pr: 41 })
    assert.deepEqual(stepIn(chain, 'A3')?.base, { branch: 'pr-a2', pr: 43 })
  })

  test(`U40 [${provider}]: не стековые случаи остаются заблокированными с номерами ожидаемых PR`, () => {
    const make = all('A1', 'A2', 'B', 'C')
    const { origin, work } = setup(make([]), [stepLine('A1', { est: EST }), stepLine('A2', { est: EST }), stepLine('B', { est: EST, depends: ['A1', 'A2'] }), stepLine('C', { est: EST, depends: ['A1'] })])
    prBranch(work, 'pr-a1', make(['A1']))
    prBranch(work, 'pr-a2', make(['A2']))
    prBranch(work, 'pr-progress', make([], { A1: 'plan-drafted' }))

    const unrelated = statusOf(work, { run: hostRunner(handlers([{ number: 51, head: 'pr-a1' }, { number: 52, head: 'pr-a2' }]), remote).run, env })
    const progress = statusOf(work, { run: hostRunner(handlers([{ number: 53, head: 'pr-progress' }]), remote).run, env })
    const nowhere = statusOf(work, { run: hostRunner(handlers([]), remote).run, env })

    assert.deepEqual([stepIn(unrelated, 'B')?.status, stepIn(unrelated, 'B')?.waitingPrs], ['blocked', [51, 52]])
    assert.deepEqual([stepIn(progress, 'C')?.status, stepIn(progress, 'C')?.waitingPrs], ['blocked', [53]])
    assert.deepEqual([stepIn(nowhere, 'C')?.status, stepIn(nowhere, 'C')?.waitingFor, stepIn(nowhere, 'C')?.waitingPrs], ['blocked', ['A1'], []])
  })

  test(`U41 [${provider}]: межроадмапная зависимость разрешается так же`, () => {
    const { origin, work } = setup([stepState('A1', { dependsOn: ['other:B1'] })], [stepLine('A1', { est: EST, depends: ['other:B1'] })], w => {
      write(w, 'docs/other/2026-01-01-other-roadmap.md', roadmapMd(stepLine('B1', { est: EST })))
      write(w, 'docs/other/roadmap-state.json', stateJson([stepState('B1')], 'other'))
    })
    git(work, 'switch', '-q', '-c', 'pr-other', 'trunk')
    write(work, 'docs/other/roadmap-state.json', stateJson([stepState('B1', { status: 'closed' })], 'other'))
    commitAll(work, 'close B1')
    git(work, 'push', '-q', 'origin', 'pr-other')
    git(work, 'switch', '-q', 'trunk')

    const res = statusOf(work, { run: hostRunner(handlers([{ number: 61, head: 'pr-other', files: ['docs/other/roadmap-state.json'] }]), remote).run, env })

    assert.deepEqual(stepIn(res, 'A1')?.base, { branch: 'pr-other', pr: 61 })
  })
}

test('U42: недоступный PR-инструмент не прерывает status', () => {
  const { work } = setup([stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'] }), stepState('A3', { dependsOn: ['A2'] })], [stepLine('A1', { checked: true, est: EST }), stepLine('A2', { est: EST, depends: ['A1'] }), stepLine('A3', { est: EST, depends: ['A2'] })])
  const cases: { host: 'github' | 'forgejo'; handlers: Parameters<typeof hostRunner>[0]; env: NodeJS.ProcessEnv }[] = [
    { host: 'github', handlers: { gh: () => ({ code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run: gh auth login' }) }, env: {} },
    { host: 'github', handlers: {}, env: {} },
    { host: 'forgejo', handlers: { node: forgejoPrs([]) }, env: {} },
    { host: 'forgejo', handlers: { node: () => ({ code: 1, stdout: '', stderr: 'API недоступен' }) }, env: FORGEJO_ENV },
  ]

  for (const item of cases) {
    const res = statusOf(work, { run: hostRunner(item.handlers, item.host === 'github' ? GITHUB : FORGE).run, env: item.env })

    assert.equal(res.result, 'ok')
    assert.equal(res.result === 'ok' && res.prSync.state, 'skipped')
    assert.ok(res.result === 'ok' && res.prSync.state === 'skipped' && res.prSync.reason.length > 0)
    assert.deepEqual(['A1', 'A2', 'A3'].map(id => stepIn(res, id)?.status), ['closed', 'ready', 'blocked'])
  }
})

test('U43: провайдер PR выбирается по хосту origin', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'] })])
  const onGithub = hostRunner({ gh: ghPrs([{ number: 71, head: 'pr-a1' }]) }, GITHUB)
  const first = statusOf(work, { run: onGithub.run, env: {} })
  const onForgejo = hostRunner({ node: forgejoPrs([{ number: 71, head: 'pr-a1' }]) }, FORGE)
  const second = statusOf(work, { run: onForgejo.run, env: FORGEJO_ENV })

  assert.ok(onGithub.calls.some(c => c.command === 'gh' && c.args.includes('list')))
  assert.ok(onGithub.calls.every(c => c.command !== 'node'))
  assert.ok(onForgejo.calls.some(c => c.command === 'node' && c.args.includes('list')) && onForgejo.calls.some(c => c.command === 'node' && c.args.includes('files')))
  assert.ok(onForgejo.calls.every(c => c.command !== 'gh'))
  assert.deepEqual(stepIn(first, 'A2')?.base, { branch: 'pr-a1', pr: 71 })
  assert.deepEqual(stepIn(second, 'A2')?.base, { branch: 'pr-a1', pr: 71 })
})

test('I1: решения принимаются по origin/<default>, а не по устаревшей копии', () => {
  const { origin, work } = setup([stepState('A1')], [stepLine('A1', { est: EST })])
  const second = repoWithOrigin().work
  git(second, 'remote', 'set-url', 'origin', origin)
  git(second, 'fetch', '-q', 'origin')
  git(second, 'switch', '-q', '-c', 'trunk', 'origin/trunk')
  write(second, STATE, stateJson([stepState('A1', { status: 'closed' })]))
  commitAll(second, 'close A1')
  write(second, 'note.txt', 'x')
  commitAll(second, 'second')
  git(second, 'push', '-q', 'origin', 'trunk')

  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })

  assert.equal(stepIn(res, 'A1')?.status, 'closed')
  assert.equal(res.result === 'ok' && res.default, 'trunk')
  assert.equal(res.result === 'ok' && res.behind, 2)
})

test('U44 (U23): старый state без ключей путей валиден и классифицируется ready', () => {
  const legacy = { id: 'A1', title: 'A1', ticket: 'TBD', dependsOn: [], status: 'not-started', estimate: { manual: { min: 1, max: 2 }, agent: { min: 0.5, max: 1 }, basis: 'initial', actualDays: null } }
  const { work } = setup([legacy as never], [stepLine('A1', { est: EST })])
  assert.deepEqual(validateRoadmaps(work, 'feat'), [])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })
  assert.equal(stepIn(res, 'A1')?.status, 'ready')
})

test('U45 (U6): шаг с blockedBy и без зависимостей — blocked с причиной', () => {
  const { work } = setup([stepState('A1', { blockedBy: ['analyst'] })], [stepLine('A1', { est: EST })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A1')?.status, stepIn(res, 'A1')?.waitingFor], ['blocked', ['analyst']])
})

test('U46 (U7): зависимости первыми, внешнее ожидание после них', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.waitingFor], ['blocked', ['A1', 'analyst']])
})

test('U47 (U8): ожидание и на main, и в базе — по-прежнему blocked', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.base], ['blocked', undefined])
})

test('U51 (U26): база сняла блок — stackable', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'], blockedBy: [] })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.base], ['stackable', { branch: 'pr-a1', pr: 31 }])
})

test('U53 (U28): ветка старше блокировки на main не снимает её', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'] })])
  write(work, STATE, stateJson([stepState('A1'), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })]))
  commitAll(work, 'block A2')
  pushAll(work)
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.waitingFor], ['blocked', ['A1', 'analyst']])
})

test('U52 (U27): блок в базе запрещает stack и добавляет источник', () => {
  const { work } = setup([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'closed' }), stepState('A2', { dependsOn: ['A1'], blockedBy: ['analyst'] })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A2')?.status, stepIn(res, 'A2')?.waitingFor], ['blocked', ['A1', 'analyst']])
})

test('U48 (U9): реально изменённый в PR шаг остаётся in-flight, ожидание не перебивает', () => {
  const { work } = setup([stepState('A1', { blockedBy: ['analyst'] })], [stepLine('A1', { est: EST })])
  prBranch(work, 'pr-a1', [stepState('A1', { status: 'implemented', blockedBy: ['analyst'] })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.deepEqual([stepIn(res, 'A1')?.status, stepIn(res, 'A1')?.pr?.number], ['in-flight', 31])
})

test('U49 (U11): closed с leftover-полем остаётся closed', () => {
  const { work } = setup([stepState('A1', { status: 'closed', blockedBy: ['analyst'] })], [stepLine('A1', { checked: true, est: EST })])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })
  assert.equal(stepIn(res, 'A1')?.status, 'closed')
})

test('U50 (U2): явный null валиден и равен отсутствию', () => {
  const { work } = setup([stepState('A1', { blockedBy: null as never })], [stepLine('A1', { est: EST })])
  assert.deepEqual(validateRoadmaps(work, 'feat'), [])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([]) }, GITHUB).run, env: {} })
  assert.equal(stepIn(res, 'A1')?.status, 'ready')
})

test('U54: отсутствующий ключ пути на main и null в PR не делают шаг in-flight', () => {
  const { testPlanPath, ...legacy } = stepState('A1')
  const { work } = setup([legacy as never], [stepLine('A1', { est: EST })])
  prBranch(work, 'pr-a1', [stepState('A1')])
  const res = statusOf(work, { run: hostRunner({ gh: ghPrs([{ number: 31, head: 'pr-a1' }]) }, GITHUB).run, env: {} })
  assert.equal(stepIn(res, 'A1')?.status, 'ready')
})
