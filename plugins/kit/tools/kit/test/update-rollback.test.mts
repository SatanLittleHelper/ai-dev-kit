import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { SUB, chosen, project, update } from './update-support.mts'
import { START } from '../src/adapters/agents-md.mts'
import { JOURNAL_DIR, UNDO_PATHS, type Manifest } from '../src/update-rollback.mts'
import type { Runner, RunResult } from '../src/update.mts'

// git-роутер как в update-preview.test.mts (includes-пины невозможны: -C абсолютный) — таблица по argv.
const gitMock = (root: string, respond: (args: string[]) => Partial<RunResult> | undefined) => {
  const calls: string[] = []
  const runner: Runner = { has: () => true, run: (command, args) => {
    calls.push([command, ...args].join(' '))
    if (command === 'git' && args[0] !== '-C' && args[0] === 'rev-parse') return { code: 0, stdout: `${root}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '', ...respond(args) }
  } }
  return { runner, calls }
}
const git = (args: string[]): string[] => (args[0] === '-C' ? args.slice(2) : args)

const JDIR = 'tmp/kit-update'
const walkTree = (root: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (r === JDIR || r.startsWith(`${JDIR}/`)) continue
      if (e.isDirectory()) walk(join(dir, e.name), r)
      else out[r] = readFileSync(join(dir, e.name), 'utf8')
    }
  }
  walk(root, '')
  return out
}
type Man = { runId: string; afterSha?: string; agents?: string[]; pluginIdsBefore?: string[]; pluginIdsAfter?: string[]; registryBefore?: string; registryAfter?: string; before?: Record<string, string>; after?: Record<string, string>; finished?: boolean }
const readManifests = (root: string): Man[] => {
  const dir = join(root, JDIR)
  if (!existsSync(dir)) return []
  const names = readdirSync(dir).filter(n => n !== '.gitignore')
  const ms = names.map(n => {
    const man = JSON.parse(readFileSync(join(dir, n, 'manifest.json'), 'utf8')) as Man
    return { man, t: readFileSync(join(dir, n, 'manifest.json')).mtimeMs }
  })
  return ms.sort((a, b) => a.t - b.t).map(x => x.man)
}
const END = '<!-- ai-dev-kit:rules:end -->' // литерал-пин; экспорт END — Task 3
const AG = (block: string) => `${START}\n${block}\n${END}\n` // сиды карт R2 — маркерный AGENTS.md

describe('kit update: C6 журнал состояний', () => {
  test('C6-U1 · before-журнал до submodule-update (read-only), after-образы — финальные байты', () => {
    const root = project(chosen('claude'))
    const settingsPath = join(root, '.claude/settings.json')
    const initial = walkTree(root)
    let beforeOk = false
    let treeOkAtSubmodule = false
    const on = (line: string): Partial<RunResult> | undefined => {
      if (line.includes('submodule update')) {
        const ms = readManifests(root)
        beforeOk = ms.length === 1 && !!ms[0].before && !ms[0].after && ms[0].finished === false && !!ms[0].registryBefore
          && Array.isArray(ms[0].pluginIdsBefore) && Array.isArray(ms[0].agents)
        treeOkAtSubmodule = JSON.stringify(walkTree(root)) === JSON.stringify(initial) // каталог журнала исключён walk'ом
        return undefined
      }
      if (line.startsWith('bash defaults/install-dev-conventions.sh')) { // последний пишущий шаг
        mkdirSync(dirname(settingsPath), { recursive: true })
        writeFileSync(settingsPath, '{"c6Late":"x"}')
        return undefined
      }
      return undefined
    }
    update(root, [], { on })
    assert.ok(beforeOk, 'before-фаза не записана (или не до движения submodule)')
    assert.ok(treeOkAtSubmodule, 'before-фаза тронула дерево проекта (только журнал, исключённый walk-ом, допустим)')
    const man = readManifests(root).at(-1)!
    assert.equal(man.finished, true)
    assert.ok(man.after && man.after['.claude/settings.json'].includes('c6Late'), 'after-образ снят рано (c6Late потерян) — запрещённая ранняя точка съёма')
    assert.ok(Array.isArray(man.pluginIdsAfter))
    assert.ok(man.registryAfter && man.registryBefore)
    assert.equal(man.runId, 'aaa'); assert.equal(man.afterSha, 'bbb') // поддержка: heads-очередь ['aaa','bbb']
    // снимок = ровно 8 ключей UNDO_PATHS; both-ABSENT пары допустимЫ в манифесте (ложную границу им эмитить
    // запрещено — это проверяется на rollback-карточках, где продюсированный манифест клинется planOf-ом)
    assert.equal(Object.keys(man.before ?? {}).length, 8)
    assert.deepEqual(Object.keys(man.after ?? {}).sort(), Object.keys(man.before ?? {}).sort())
  })

  test('C6-U12 · кольцо 3: ротация вытесняет самый старый finished-прогон', () => {
    const root = project(chosen('claude'))
    const q = ['b1', 'a1', 'b2', 'a2', 'b3', 'a3', 'b4', 'a4'] // очередь: родитель→before, дочерний→after
    const on = (line: string): Partial<RunResult> | undefined =>
      line.includes(' rev-parse HEAD') ? { stdout: `${q.shift()}\n` } : undefined
    for (let i = 0; i < 4; i++) update(root, [], { on })
    const dirs = readdirSync(join(root, JDIR)).filter(n => n !== '.gitignore')
    assert.equal(dirs.length, 3)
    assert.equal(dirs.includes('b1'), false)
    assert.equal(dirs.includes('b4'), true)
    // откат бёрёт ПОСЛЕДНИЙ finished-прогон за один шаг (не дальше)
    const { runner, calls } = gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'a4\n' } : undefined)
    const out = dispatch(['update', '--rollback'], root, runner)
    assert.equal(JSON.parse(out.stdout).beforeSha, 'b4')
    assert.ok(calls.some(l => l.includes('checkout') && l.includes('b4')))
  })
})

describe('kit update: C6 повторный прогон и коммит журнала', () => {
  const heads = (queue: string[], write?: (line: string) => void) => (line: string): Partial<RunResult> | undefined => {
    write?.(line)
    return line.includes(' rev-parse HEAD') ? { stdout: `${queue.shift()}\n` } : undefined
  }
  const rollbackFrom = (root: string, head: string) =>
    dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: `${head}\n` } : undefined).runner)

  test('rollback оставляет доставленные правила, следующее обновление синхронизирует их', () => {
    const source = `${SUB}/configs/lint/typescript.mjs`
    const root = project({ ...chosen('opencode'), 'package.json': JSON.stringify({ devDependencies: { typescript: '5' } }), [source]: 'v1' })
    update(root, [], { on: line => { if (line.includes('submodule update')) writeFileSync(join(root, source), 'v2'); return undefined } })
    const copy = join(root, '.shared-rules/configs/lint/typescript.mjs')
    assert.equal(readFileSync(copy, 'utf8'), 'v2')
    const runner = gitMock(root, args => {
      if (git(args)[0] === 'checkout') writeFileSync(join(root, source), 'v1')
      if (args[0] === '-C' && git(args)[0] === 'rev-parse') return { stdout: 'bbb\n' }
      return undefined
    }).runner
    dispatch(['update', '--rollback'], root, runner)
    assert.equal(readFileSync(copy, 'utf8'), 'v2')
    update(root)
    assert.equal(readFileSync(copy, 'utf8'), 'v1')
  })

  test('после повторного update откат возвращает версию до обновления', () => {
    const root = project({ ...chosen('opencode'), 'opencode.jsonc': 'v1' })
    update(root, [], { on: heads(['aaa', 'bbb'], line => { if (line === 'bash mods/install-opencode.sh') writeFileSync(join(root, 'opencode.jsonc'), 'v2') }) })
    update(root, [], { on: heads(['bbb', 'bbb']) })
    const out = rollbackFrom(root, 'bbb')
    assert.equal(JSON.parse(out.stdout).beforeSha, 'aaa', out.stdout)
    assert.equal(readFileSync(join(root, 'opencode.jsonc'), 'utf8'), 'v1')
  })

  test('повтор только по Claude Code сохраняет сведения о плагинах Codex в полном журнале', () => {
    const claudeConfig = '.claude/settings.json'
    const codexConfig = '.codex/config.toml'
    const codexId = 'codex-extra@ai-dev-kit'
    const claudeId = 'claude-extra@ai-dev-kit'
    const root = project({
      ...chosen('claude', 'codex'),
      [claudeConfig]: JSON.stringify({ enabledPlugins: {} }),
      [codexConfig]: '',
    })
    update(root, [], { on: heads(['aaa', 'bbb'], line => {
      if (line.startsWith('bash mods/install-codex-plugins.sh')) {
        writeFileSync(join(root, codexConfig), `[plugins."${codexId}"]\nenabled = true\n`)
      }
    }) })
    assert.ok(readManifests(root).at(-1)?.pluginIdsAfter?.includes(codexId))

    writeFileSync(join(root, codexConfig), '')
    update(root, ['--agents', 'claude'], { on: heads(['bbb', 'bbb'], line => {
      if (line.startsWith('bash mods/install-mods.sh')) {
        writeFileSync(join(root, claudeConfig), JSON.stringify({ enabledPlugins: { [claudeId]: true } }))
      }
    }) })
    const [journal] = readManifests(root)
    assert.equal(journal.afterSha, 'bbb')
    assert.ok(journal.pluginIdsAfter?.includes(claudeId), 'новые сведения о Claude Code не записаны')
    assert.ok(journal.pluginIdsAfter?.includes(codexId), 'повтор по Claude Code затёр сведения о Codex')
  })

  test('правка между прогонами не затирается откатом', () => {
    const root = project({ ...chosen('opencode'), 'opencode.jsonc': 'v1' })
    update(root, [], { on: heads(['aaa', 'bbb'], line => { if (line === 'bash mods/install-opencode.sh') writeFileSync(join(root, 'opencode.jsonc'), 'v2') }) })
    writeFileSync(join(root, 'opencode.jsonc'), 'моя правка')
    update(root, [], { on: heads(['bbb', 'bbb']) })
    assert.equal(rollbackFrom(root, 'bbb').code, 1)
    assert.equal(readFileSync(join(root, 'opencode.jsonc'), 'utf8'), 'моя правка')
  })

  test('только пустой прогон — откатывать нечего, а не «ok»', () => {
    const root = project(chosen('opencode'))
    update(root, [], { on: heads(['aaa', 'aaa']) })
    assert.equal(rollbackFrom(root, 'aaa').code, 2)
  })

  test('журнал сам себя исключает из git', () => {
    const root = project(chosen('opencode'))
    update(root)
    assert.equal(readFileSync(join(root, JDIR, '.gitignore'), 'utf8'), '*\n')
  })
})

describe('kit update: C6 rollback-ядро', () => {
const ABSENT = 'ABSENT'
const merge = (base: Record<string, string>, extra: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = { ...base }
  for (const k of Object.keys(extra)) out[k] = extra[k]
  return out
}
// seedJournal: манифест + ПРЕДСОЗДАНИЕ файлов дерева равными after-образам (карты R2 не зависят от Task 1).
function seedJournal(root: string, man: Partial<Manifest> & { runId: string; after?: Record<string, string>; before?: Record<string, string> }): void {
  const after = merge(Object.fromEntries(UNDO_PATHS.map(p => [p, ABSENT])), man.after ?? {})
  const before = merge(Object.fromEntries(UNDO_PATHS.map(p => [p, ABSENT])), man.before ?? {})
  const full: Manifest = {
    runId: man.runId, agents: man.agents ?? [], pluginIdsBefore: man.pluginIdsBefore ?? [],
    registryBefore: man.registryBefore ?? ABSENT, finished: true,
    ...man, after, before,
  } as Manifest
  const dir = join(root, JOURNAL_DIR, man.runId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(full, null, 2)}\n`)
  for (const [rel, text] of Object.entries(after)) if (text !== ABSENT) {
    const target = join(root, rel)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
}

test('C6-U2 · нет журнала → blocked/2 в apply и preview, allow-list чтений, дерево цело', () => {
  const root = project(chosen('claude'))
  for (const args of [['--rollback'], ['--rollback', '--preview']] as string[][]) {
    const { runner, calls } = gitMock(root, () => undefined)
    const tree = walkTree(root)
    const out = dispatch(['update', ...args], root, runner)
    assert.equal(out.code, 2)
    const r = JSON.parse(out.stdout)
    assert.equal(r.result, 'blocked')
    assert.match(r.reason, /откат не начинался/)
    assert.match(r.reason, /checkout/) // ручной путь
    assert.ok(calls.every(l => /\b(rev-parse|status)\b/.test(l)), calls.join('|'))
    assert.deepEqual(walkTree(root), tree)
  }
})

test('C6-U3 · полный rollback opencode-only (агенты без claude/codex) → ok/0; checkout+rev-parse; offline; без .git/hooks-границы', () => {
  const root = project(chosen('opencode'))
  seedJournal(root, {
    runId: 'sha-a', afterSha: 'sha-b', agents: ['opencode'], // versions-граница N/A: agents∩{claude,codex}=∅
    pluginIdsBefore: [], pluginIdsAfter: [], registryBefore: 'R', registryAfter: 'R',
    before: { 'AGENTS.md': AG('B0'), 'opencode.jsonc': '{}', '.claude/dev-conventions.json': '{"kit":{"agents":["opencode"]}}\n' },
    after: { 'AGENTS.md': AG('B0'), 'opencode.jsonc': '{}', '.claude/dev-conventions.json': '{"kit":{"agents":["opencode"]}}\n' },
  })
  const { runner, calls } = gitMock(root, a => (a[0] === '-C' && git(a)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined))
  const out = dispatch(['update', '--rollback'], root, runner)
  assert.equal(out.code, 0)
  const r = JSON.parse(out.stdout)
  assert.equal(r.result, 'ok')
  assert.equal(r.beforeSha, 'sha-a'); assert.equal(r.afterSha, 'sha-b')
  assert.ok(calls.some(l => l.includes('checkout') && l.includes('sha-a')))
  assert.ok(calls.every(l => /\b(rev-parse|checkout)\b/.test(l)), calls.join('|')) // offline allow-list ядра
  assert.equal(calls.filter(l => /^(claude|codex|npx)\b/.test(l)).length, 0) // программы-агенты (путь .claude/ не матчится)
  assert.equal(r.boundaries.some((b: { path?: string }) => (b.path ?? '').startsWith('.git/hooks')), false) // git-хуки — вне границ, записей нет
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), AG('B0')) // unchanged (before==after==current)
  assert.equal(JSON.stringify(r).includes('"versions"'), false) // строки versions-границы нет (N/A)
})

test('C6-U9 · checkout 128 → blocked/2, «откат не начинался», границы 2–3 не тронуты', () => {
  const root = project(chosen('claude'))
  seedJournal(root, {
    runId: 'sha-a', afterSha: 'sha-b', agents: ['claude'],
    pluginIdsBefore: ['kit@ai-dev-kit'], pluginIdsAfter: ['kit@ai-dev-kit'], registryBefore: 'R', registryAfter: 'R',
    before: { '.claude/settings.json': '{B}' }, after: { '.claude/settings.json': '{A}' },
  })
  const tree = walkTree(root)
  const { runner } = gitMock(root, a => git(a)[0] === 'checkout' ? { code: 128, stderr: 'fatal: не отсюда' } : git(a)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined)
  const out = dispatch(['update', '--rollback'], root, runner)
  assert.equal(out.code, 2)
  assert.match(JSON.parse(out.stdout).reason, /откат не начинался/)
  assert.equal(readFileSync(join(root, '.claude/settings.json'), 'utf8'), '{A}') // файловая граница НЕ применена
  assert.deepEqual(walkTree(root), tree)
})

test('C6-U10 · журнал есть, submodule без .git → blocked/2', () => {
  const root = project(chosen('claude'))
  seedJournal(root, { runId: 'sha-a', afterSha: 'sha-b', agents: ['claude'], pluginIdsBefore: [], pluginIdsAfter: [], registryBefore: 'R', registryAfter: 'R', before: {}, after: {} })
  rmSync(join(root, SUB, '.git'), { force: true })
  const tree = walkTree(root)
  const out = dispatch(['update', '--rollback'], root, gitMock(root, () => undefined).runner)
  assert.equal(out.code, 2)
  assert.match(JSON.parse(out.stdout).reason, /откат не начинался/)
  assert.deepEqual(walkTree(root), tree)
})

test('C6-U11 · combo-reject до первого git; --agents игнорируется (агенты из журнала); идемпотентность', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = gitMock(root, () => undefined)
  const combo = dispatch(['update', '--rollback', '--from-sha', 'aaa'], root, runner)
  assert.equal(combo.code, 2)
  assert.equal(calls.length, 0) // ни одного git-вызова
  assert.match(JSON.parse(combo.stdout).reason, /откат не начинался/)

  const seed = (_flag = 1) => seedJournal(root, {
    runId: 'sha-a', afterSha: 'sha-b', agents: ['opencode'], pluginIdsBefore: [], pluginIdsAfter: [],
    registryBefore: 'R', registryAfter: 'R',
    // ДРЕЙФ (b≠a): повтор отката обязан давать unchanged, а не ложный «skipped (правки нет)» — ревью #1
    before: { 'AGENTS.md': AG('B0'), 'opencode.jsonc': '{}' }, after: { 'AGENTS.md': AG('B1'), 'opencode.jsonc': '{}' },
  })
  const devBefore = readFileSync(join(root, '.claude', 'dev-conventions.json'), 'utf8')
  seed(1)
  const rb = (stdout: string) => JSON.parse(stdout).boundaries.map((x: { kind: string; path?: string; status: string }) => `${x.kind}:${x.path ?? ''}=${x.status}`)
  const a = dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner)
  assert.equal(a.code, 0)
  assert.ok(rb(a.stdout).includes('file:AGENTS.md=restored')) // дрейф B1→B0 откачен
  const b = dispatch(['update', '--rollback', '--agents', 'claude'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner)
  assert.equal(b.code, 0)
  assert.ok(rb(b.stdout).includes('file:AGENTS.md=unchanged')) // повтор: уже откатано — unchanged (регрессия ревью #1)
  assert.deepEqual(rb(b.stdout), rb(dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner).stdout)) // --agents не влияет; стабильно
  assert.equal(readFileSync(join(root, '.claude', 'dev-conventions.json'), 'utf8'), devBefore) // saveAgents не зван: агенты берутся из журнала
  const c = dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-a\n' } : undefined).runner) // повтор: current=before everywhere
  assert.equal(c.code, 0)
  assert.ok(JSON.parse(c.stdout).boundaries.every((x: { status: string }) => x.status === 'unchanged'), 'повтор отката: unchanged, не skipped')
  const rc = JSON.parse(c.stdout)
  assert.equal(rc.result, 'ok') // (consolidated with line above)
})

  test('C6-U4 · файл правился после обновления → skipped (правка цела), прочие restored, partial/1', () => {
    const root = project(chosen('claude'))
    seedJournal(root, {
      runId: 'sha-a', afterSha: 'sha-b', agents: ['claude'],
      pluginIdsBefore: ['kit@ai-dev-kit'], pluginIdsAfter: ['kit@ai-dev-kit'], registryBefore: 'R', registryAfter: 'R',
      before: { '.claude/settings.json': '{B}', 'AGENTS.md': AG('aB') },
      after: { '.claude/settings.json': '{A}', 'AGENTS.md': AG('aA') },
    })
    writeFileSync(join(root, '.claude/settings.json'), 'USER-EDIT') // ≠ after-образа
    const { runner } = gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined)
    const out = dispatch(['update', '--rollback'], root, runner)
    assert.equal(out.code, 1)
    const r = JSON.parse(out.stdout)
    assert.equal(r.result, 'partial')
    assert.equal(r.boundaries.find((b: { path?: string }) => b.path === '.claude/settings.json').status, 'skipped')
    assert.equal(readFileSync(join(root, '.claude/settings.json'), 'utf8'), 'USER-EDIT')
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), AG('aB')) // restored через маркерный срез (Task 3)
    assert.ok(r.remaining.some((x: string) => x.includes('.claude/settings.json')))
  })

  test('C6-U8 · маркерный срез: (а) внеблок цел+блок=before; (б) без маркеров→skipped; (в) внутриблок-правка отбрасывается', () => {
    const cases: [string, string, string, 'restored' | 'skipped'][] = [
      ['(а) внеблок правлен после применения', AG('aB'), AG('aA') + 'USER-COMMENT', 'restored'],
      ['(б) маркерный блок удалён пользователем', AG('aB'), 'no markers at all', 'skipped'],
      ['(в) внутриблок-правка при целых маркерах', AG('aB'), AG('EDITED-INSIDE'), 'restored'],
    ]
    for (const [label, beforeAg, current, expected] of cases) {
      const root = project(chosen('claude'))
      seedJournal(root, {
        runId: 'sha-a', afterSha: 'sha-b', agents: ['claude'],
        pluginIdsBefore: [], pluginIdsAfter: [], registryBefore: 'R', registryAfter: 'R',
        before: { 'AGENTS.md': beforeAg }, after: { 'AGENTS.md': AG('aA') }, // after=выход применения; current пишется ниже
      })
      writeFileSync(join(root, 'AGENTS.md'), current)
      const { runner } = gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined)
      const out = dispatch(['update', '--rollback'], root, runner)
      const r = JSON.parse(out.stdout)
      const b = r.boundaries.find((x: { path?: string }) => x.path === 'AGENTS.md')  // seed before=(2-й элемент) — чистый; current пишется ниже
      assert.equal(b.status, expected, label)
      if (expected === 'restored') {
        assert.ok(readFileSync(join(root, 'AGENTS.md'), 'utf8').includes('aB'), label) // before-блок вернулся
        if (label.startsWith('(а')) assert.ok(readFileSync(join(root, 'AGENTS.md'), 'utf8').includes('USER-COMMENT'), label) // внеблок цел
        if (label.startsWith('(в')) assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8').includes('EDITED-INSIDE'), false, label) // внутриблок отброшен
      } else {
        assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), current) // файл НЕ тронут
        assert.equal(out.code, 1)
      }
    }
  })

  test('C6-U5 · ненулевой дифф пинов: версии-граница предперечислена; preview — план/0 без записей; apply — partial/1, CLI не дёргается', () => {
    const REG = (sha: string) => JSON.stringify({ version: 1, components: [
      { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
      { id: 'angular-best-practices', kind: 'external-plugin', source: { url: 'https://example/angular.git', sha } },
    ] })
    const seed = () => { const root = project(chosen('claude', 'codex')); seedJournal(root, {
      runId: 'sha-a', afterSha: 'sha-b', agents: ['claude', 'codex'],
      pluginIdsBefore: ['kit@ai-dev-kit'], pluginIdsAfter: ['kit@ai-dev-kit'],
      registryBefore: REG('a'.repeat(40)), registryAfter: REG('b'.repeat(40)),
      before: { 'AGENTS.md': AG('B0') }, after: { 'AGENTS.md': AG('B0') },
    }); return root }
    const rootP = seed()
    const treeP = walkTree(rootP)
    const pv = dispatch(['update', '--rollback', '--preview'], rootP, gitMock(rootP, () => undefined).runner)
    assert.equal(pv.code, 0)
    assert.match(JSON.stringify(JSON.parse(pv.stdout).plan.unsupported), /версии/)
    assert.deepEqual(walkTree(rootP), treeP) // ни одной записи
    const rootA = seed()
    const { runner, calls } = gitMock(rootA, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined)
    const ap = dispatch(['update', '--rollback'], rootA, runner)
    assert.equal(ap.code, 1)
    const r = JSON.parse(ap.stdout)
    assert.equal(r.result, 'partial')
    assert.ok(r.remaining.some((x: string) => x.includes('версии')))
    assert.equal(calls.filter(l => /^(claude|codex|npx)\b/.test(l)).length, 0) // агентский CLI не дёргается
    assert.equal(r.boundaries.find((b: { kind: string }) => b.kind === 'versions').status, 'unsupported')
  })

  test('C6-U6 · нулевой дифф пинов+id (заголовок разнится) → versions unchanged, ok/0', () => {
    const reg = (title: string) => JSON.stringify({ version: 1, components: [
      { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
      { id: 'angular-best-practices', kind: 'external-plugin', title, source: { url: 'https://example/angular.git', sha: 'c'.repeat(40) } },
    ] })
    const root = project(chosen('claude'))
    seedJournal(root, {
      runId: 'sha-a', afterSha: 'sha-b', agents: ['claude'],
      pluginIdsBefore: ['kit@ai-dev-kit'], pluginIdsAfter: ['kit@ai-dev-kit'],
      registryBefore: reg('старый заголовок'), registryAfter: reg('новый заголовок'), // не-pin различие
      before: { 'AGENTS.md': AG('B0') }, after: { 'AGENTS.md': AG('B0') },
    })
    const out = dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner)
    assert.equal(out.code, 0)
    const r = JSON.parse(out.stdout)
    assert.equal(r.result, 'ok')
    assert.equal(r.boundaries.find((b: { kind: string }) => b.kind === 'versions').status, 'unchanged') // откат не наказывает no-op прогон
  })

  test('C6 (render) · --text: шапка результата, план-до-отката, без restart-строки', () => {
    const root = project(chosen('claude', 'codex'))
    seedJournal(root, {
      runId: 'sha-a', afterSha: 'sha-b', agents: ['claude', 'codex'],
      pluginIdsBefore: ['kit@ai-dev-kit'], pluginIdsAfter: ['kit@ai-dev-kit'],
      registryBefore: JSON.stringify({ version: 1, components: [{ id: 'angular-best-practices', kind: 'external-plugin', source: { url: 'https://example/a.git', sha: 'a'.repeat(40) } }] }),
      registryAfter: JSON.stringify({ version: 1, components: [{ id: 'angular-best-practices', kind: 'external-plugin', source: { url: 'https://example/a.git', sha: 'b'.repeat(40) } }] }),
      before: { 'AGENTS.md': AG('B0') }, after: { 'AGENTS.md': AG('B0') },
    })
    const out = dispatch(['update', '--rollback', '--text'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner)
    assert.ok(out.stdout.startsWith('результат: '))
    assert.match(out.stdout, /подоткатно: sha-a/)
    assert.match(out.stdout, /не поддерживается \(до отката\)/) // версии-план предперечислен в тексте
    assert.equal(/Перезапустите|перезапустите/i.test(out.stdout), false) // rollback не переодевает update-рендер
  })

  test('C6-U8 (live-кейс d) · AGENTS.md не правился после прогона → побайтовый restore даже без маркеров в before', () => {
    const root = project(chosen('opencode'))
    const afterFile = '# consumer\n' + AG('B1') // update довёл блок до файла, который был '# consumer\n'
    seedJournal(root, {
      runId: 'sha-a', afterSha: 'sha-b', agents: ['opencode'],
      pluginIdsBefore: [], pluginIdsAfter: [], registryBefore: 'R', registryAfter: 'R',
      before: { 'AGENTS.md': '# consumer\n' }, after: { 'AGENTS.md': afterFile },
    })
    // seedJournal пред-создал дерево равным after; правок пользователя нет
    const out = dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner)
    assert.equal(out.code, 0) // live-сценарий file:// origin давал partial до фикса приоритета
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), '# consumer\n')
  })

  test('C6-U7 · добавленные обновлением файл и плагин-id: живы, предперечислены, partial/1', () => {
    const root = project(chosen('claude'))
    seedJournal(root, {
      runId: 'sha-a', afterSha: 'sha-b', agents: ['claude'],
      pluginIdsBefore: ['kit@ai-dev-kit'], pluginIdsAfter: ['kit@ai-dev-kit', 'roadmap@ai-dev-kit'],
      registryBefore: 'R', registryAfter: 'R',
      before: { 'AGENTS.md': AG('B0') }, after: { 'AGENTS.md': AG('B0'), 'docs/added-by-kit.md': '# добавлен обновлением\n' },
    })
    const out = dispatch(['update', '--rollback'], root, gitMock(root, g => g[0] === '-C' && git(g)[0] === 'rev-parse' ? { stdout: 'sha-b\n' } : undefined).runner)
    assert.equal(out.code, 1)
    const r = JSON.parse(out.stdout)
    assert.ok(existsSync(join(root, 'docs/added-by-kit.md'))) // НЕ удалён
    assert.ok(r.boundaries.some((b: { path?: string; status: string }) => b.path === 'docs/added-by-kit.md' && b.status === 'unsupported'))
    assert.match(JSON.stringify(r.plan.unsupported), /docs\/added-by-kit\.md|roadmap@/)
    assert.match(JSON.stringify(r.plan.unsupported), /roadmap@ai-dev-kit/)
    assert.match(JSON.stringify(r.plan.unsupported), /added-by-kit/)
  })
})
