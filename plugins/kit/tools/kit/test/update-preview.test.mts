import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import { parseLsRemoteSymref, renderPreviewText, type PreviewReport } from '../src/update-preview.mts'
import { chosen, project } from './update-support.mts'
import type { Runner, RunResult } from '../src/update.mts'

// git-роутер: argv → ответ из таблицы; `rev-parse --show-toplevel` (без -C) — корень; write-подкоманды не эмитим.
const gitMock = (root: string, respond: (args: string[]) => Partial<RunResult> | undefined) => {
  const calls: string[] = []
  const runner: Runner = { has: () => true, run: (command, args) => {
    calls.push([command, ...args].join(' '))
    if (command === 'git' && args[0] !== '-C' && args[0] === 'rev-parse') return { code: 0, stdout: `${root}\n`, stderr: '' }
    return { code: 0, stdout: '', stderr: '', ...respond(args) }
  } }
  return { runner, calls }
}
const git = (args: string[]): string[] => (args[0] === '-C' ? args.slice(2) : args) // отбросить `-C <kit>`
const LS = (sha: string) => `ref: refs/heads/main\tHEAD\n${sha}\tHEAD\n` // реальный формат: вторая колонка = запрошенный HEAD

test('C4-U2: same sha → upToDate, пустые диффы, fetch не вызывался, код 0', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = gitMock(root, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-a') }
  })
  const out = dispatch(['update', '--preview'], root, runner)
  assert.equal(out.code, 0)
  const r = JSON.parse(out.stdout)
  assert.equal(r.result, 'preview'); assert.equal(r.upToDate, true)
  assert.deepEqual(r.components, { added: [], updated: [], removed: [] })
  assert.deepEqual(r.workflow?.significant, [])
  assert.equal(calls.some(l => /\bfetch\b/.test(l)), false)
})

test('C4-U2 (text): «обновлений нет», без пустых заголовков дифф-групп', () => {
  const root = project(chosen('claude'))
  const { runner } = gitMock(root, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-a') }
  })
  const text = dispatch(['update', '--preview', '--text'], root, runner).stdout
  assert.match(text, /обновлений нет/)
  assert.doesNotMatch(text, /(добавятся|обновятся|исчезнут):\s*$/m)
})

test('C4-U3 (а): ls-remote упал → код 2 «применение не начиналось» + имя операции', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = gitMock(root, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { code: 128, stderr: 'Could not read from remote' }
  })
  const out = dispatch(['update', '--preview'], root, runner)
  assert.equal(out.code, 2)
  const r = JSON.parse(out.stdout)
  assert.equal(r.result, 'blocked')
  assert.match(r.reason, /применение не начиналось/)
  assert.match(r.reason, /ls-remote/)
  assert.equal(calls.some(l => /\bfetch\b/.test(l)), false)
})

test('C4-U3 (б): fetch упал (ls-remote ок) → код 2, имя fetch в причине, нет write-argv', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = gitMock(root, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-b') }
    if (g[0] === 'fetch') return { code: 1, stderr: 'fetch failed' }
  })
  const out = dispatch(['update', '--preview'], root, runner)
  assert.equal(out.code, 2)
  const r = JSON.parse(out.stdout)
  assert.equal(r.result, 'blocked')
  assert.match(r.reason, /fetch/)
  assert.match(r.reason, /применение не начиналось/)
  assert.equal(calls.some(l => /\b(checkout|switch|config|clone|pull|submodule)\b/.test(l)), false)
})

test('C4-U4: --preview + --from-sha → код 2 про --preview, git не дёргается', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = gitMock(root, () => undefined)
  const out = dispatch(['update', '--preview', '--from-sha', 'aaa'], root, runner)
  assert.equal(out.code, 2)
  assert.match(out.stdout, /--preview/)
  assert.deepEqual(calls, [])
})

// old/new реестры — JSON-строки, которые gitMock отдаёт на `show <sha>:registry/components.json`.
const reg = (components: unknown[]): string => JSON.stringify({ version: 1, components })
const OLD = reg([
  { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
  { id: 'quick-actions', kind: 'mod', source: './mods/quick-actions', title: 'A' },
  { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow', delivery: { codex: { source: './plugins/pr-flow-codex' } } },
  { id: 'angular-best-practices', kind: 'external-plugin', source: { url: 'https://github.com/x/angular.git', sha: 'a'.repeat(40) } },
  { id: 'tool:flow', kind: 'tool', source: './plugins/kit/tools/flow' },
])
const NEW = reg([
  { id: 'kit', kind: 'skill-plugin', source: './plugins/kit' },
  { id: 'quick-actions', kind: 'mod', source: './mods/quick-actions', title: 'B' }, // только title → НЕ updated (U6)
  { id: 'pr-flow', kind: 'mod', source: './mods/pr-flow', delivery: { codex: { source: './plugins/pr-flow-codex-v2' } } },
  { id: 'angular-best-practices', kind: 'external-plugin', source: { url: 'https://github.com/x/angular.git', sha: 'b'.repeat(40) } },
  { id: 'roadmap', kind: 'skill', source: './plugins/kit/skills/roadmap' },
])
const baseGit = (root: string, oldText: string, newText: string) => gitMock(root, args => {
  const g = git(args)
  if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
  if (g[0] === 'ls-remote') return { stdout: LS('sha-b') }
  if (g[0] === 'merge-base') return { stdout: 'sha-a\n' }
  if (g[0] === 'log') return { stdout: '' }
  if (g[0] === 'show') return { stdout: g[1].startsWith('sha-a:') ? oldText : newText }
  // fetch — дефолт код 0
  return undefined
})

test('C4-U1: current≠target — полный preview, применения нет', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = baseGit(root, OLD, NEW)
  const out = dispatch(['update', '--preview'], root, runner)
  assert.equal(out.code, 0)
  const r = JSON.parse(out.stdout)
  assert.equal(r.result, 'preview'); assert.equal(r.currentSha, 'sha-a'); assert.equal(r.targetSha, 'sha-b')
  assert.equal(r.upToDate, false)
  assert.deepEqual(r.components.added, ['roadmap']); assert.deepEqual(r.components.removed, ['tool:flow'])
  assert.ok(r.components.updated.some((u: { id: string }) => u.id === 'pr-flow'))
  assert.match(r.nextCommand, /update --agents/)
  assert.equal(calls.some(l => /submodule update|checkout|switch/.test(l)), false)

  // `--text` (OLD≠NEW): человекочитаемые дифф-группы обязательны (spec R2) — заголовки с содержимым.
  const text = dispatch(['update', '--preview', '--text'], root, baseGit(root, OLD, NEW).runner).stdout
  assert.match(text, /добавятся:[^\n]*roadmap/)
  assert.match(text, /исчезнут:[^\n]*tool:flow/)
  assert.match(text, /обновятся:\n\s+- pr-flow \(/)
})

test('C4-U3b: old `show` код 128 / new-реестр непарсится → код 2 «применение не начиналось» + имя реестра', () => {
  const rootA = project(chosen('claude'))
  const { runner: rA } = gitMock(rootA, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-b') }
    if (g[0] === 'show') return g[1].startsWith('sha-a:') ? { code: 128, stderr: 'fatal: bad object' } : { stdout: NEW }
    return undefined
  })
  const a = dispatch(['update', '--preview'], rootA, rA)
  assert.equal(a.code, 2)
  assert.match(JSON.parse(a.stdout).reason, /registry\/components\.json/)
  assert.match(JSON.parse(a.stdout).reason, /применение не начиналось/)

  const rootB = project(chosen('claude'))
  const { runner: rB } = gitMock(rootB, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-b') }
    if (g[0] === 'show') return { stdout: g[1].startsWith('sha-a:') ? OLD : '{битый' }
    return undefined
  })
  const b = dispatch(['update', '--preview'], rootB, rB)
  assert.equal(b.code, 2)
  assert.match(JSON.parse(b.stdout).reason, /registry\/components\.json/)
})

test('C4-U6: bits по source(вкл.sha)/delivery; added/removed по id; title игнор', () => {
  const root = project(chosen('claude'))
  const { runner } = baseGit(root, OLD, NEW)
  const r = JSON.parse(dispatch(['update', '--preview'], root, runner).stdout)
  const up = Object.fromEntries(r.components.updated.map((u: { id: string; bits: string[] }) => [u.id, u.bits]))
  assert.deepEqual(up['pr-flow'], ['delivery'])
  assert.deepEqual(up['angular-best-practices'], ['source'])
  assert.equal(up['quick-actions'], undefined) // title — не канал доставки
  assert.deepEqual(r.components.added, ['roadmap'])
  assert.deepEqual(r.components.removed, ['tool:flow'])
})

test('C4-U10: agents из kit.agents → nextCommand + agentsFrom:config; без config — files; needs-input нет', () => {
  const cfg = project(chosen('claude', 'opencode'))
  const { runner } = baseGit(cfg, OLD, OLD)
  const json = JSON.parse(dispatch(['update', '--preview'], cfg, runner).stdout)
  assert.equal(json.nextCommand, 'node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts update --agents claude,opencode')
  assert.equal(json.agentsFrom, 'config')
  const text = dispatch(['update', '--preview', '--text'], cfg, runner).stdout
  assert.equal(text.match(/Применение: (.+)/)?.[1], json.nextCommand)

  const files = project() // без dev-conventions → resolveAgents=null → detectAgents (в fixture нет .codex/opencode.jsonc → ['claude'])
  const filesJson = JSON.parse(dispatch(['update', '--preview'], files, baseGit(files, OLD, OLD).runner).stdout)
  assert.equal(filesJson.agentsFrom, 'files')
  assert.equal(filesJson.nextCommand, 'node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts update --agents claude')
  assert.notEqual(filesJson.result, 'needs-input')
})

// git log --name-only --format=__C__%s: subject + пути под ним, пустая строка между коммитами.
const LOG_SIG = [
  '__C__feat: new rule', 'rules/new.md', '',
  '__C__fix: flow cli', 'plugins/kit/tools/flow/cli/x.mts', '',
  '__C__chore: buttons', 'mods/pr-flow/src/y.ts', '',
  '__C__docs: readme', 'README.md', '', // шум — не сигнатура
  '__C__fix typo', 'docs/prose.md', '', // шум
  '__C__test: unit', 'tests/z.test.mts', '', // шум
  '__C__setup tweak', 'setup.sh', '',
].join('\n')

test('C4-U7: значимые субъекты по сигнатурам путей; JSON полный, --text с капом', () => {
  const root = project(chosen('claude'))
  const respond = (a: string[]): Partial<RunResult> | undefined => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-b') }
    if (g[0] === 'merge-base') return { stdout: 'sha-a\n' }
    if (g[0] === 'log') return { stdout: LOG_SIG }
    if (g[0] === 'show') return { stdout: g[1].startsWith('sha-a:') ? OLD : NEW }
    return undefined
  }
  const r = JSON.parse(dispatch(['update', '--preview'], root, gitMock(root, respond).runner).stdout)
  assert.deepEqual(r.workflow.significant, ['feat: new rule', 'fix: flow cli', 'chore: buttons', 'setup tweak'])
  const text = dispatch(['update', '--preview', '--text'], root, gitMock(root, respond).runner).stdout
  const shown = countWorkflowBullets(text)
  assert.ok(shown <= 5 && shown >= 4) // кап 5; при 4 значимых — без счётчика «и ещё»
})

// Пули списка изменений живут только в workflow-секции (--text): вне её в отчёте есть
// буллеты `обновятся:`, которые считаются по другой системе.
function countWorkflowBullets(text: string): number {
  const workflowSection = text.slice(text.indexOf('workflow'), text.indexOf('Применение:'))
  return (workflowSection.match(/^\s{2}- /gm) ?? []).length
}

test('C4-U8: old не предок new (merge-base≠old) → диапазон от base, rewritten:true, currentSha прежний', () => {
  const root = project(chosen('claude'))
  const { runner, calls } = gitMock(root, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-old\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-new') }
    if (g[0] === 'merge-base') return { stdout: 'sha-base\n' }
    if (g[0] === 'log') return { stdout: '__C__feat: rule\nrules/x.md\n' }
    if (g[0] === 'show') return { stdout: reg([{ id: 'kit', kind: 'skill-plugin', source: './plugins/kit' }]) }
    return undefined
  })
  const r = JSON.parse(dispatch(['update', '--preview'], root, runner).stdout)
  assert.equal(r.currentSha, 'sha-old') // НЕ base
  assert.equal(r.workflow.rewritten, true)
  assert.ok(r.workflow.significant.includes('feat: rule'))
  // журнал берёт диапазон от base (pin против «пустого/впечатляющего» списка при переписанной истории):
  assert.ok(calls.some(l => /\blog\b/.test(l) && l.includes('sha-base..sha-new')), `нет диапазона sha-base..sha-new в журнале: ${calls.join(' | ')}`)
  assert.equal(calls.some(l => /\blog\b/.test(l) && l.includes('sha-old..')), false) // НЕ от current
})

test('C4-U9: git log упал → note «история недоступна», остальной отчёт живой, код 0', () => {
  const root = project(chosen('claude'))
  const { runner } = gitMock(root, a => {
    const g = git(a)
    if (g[0] === 'rev-parse') return { stdout: 'sha-a\n' }
    if (g[0] === 'ls-remote') return { stdout: LS('sha-b') }
    if (g[0] === 'merge-base') return { stdout: 'sha-a\n' }
    if (g[0] === 'log') return { code: 1, stderr: 'boom' }
    if (g[0] === 'show') return { stdout: g[1].startsWith('sha-a:') ? OLD : NEW }
    return undefined
  })
  const out = dispatch(['update', '--preview'], root, runner)
  assert.equal(out.code, 0)
  const r = JSON.parse(out.stdout)
  assert.deepEqual(r.workflow.significant, [])
  assert.match(r.workflow.note, /история недоступна/)
  assert.ok(r.components.added.length > 0) // компоненты остались живыми
})

test('C4-U5: allow-list только; рабочее дерево не тронуто', () => {
  const root = project(chosen('claude'))
  const walk = (dir: string, base = ''): Record<string, string> => Object.fromEntries(
    readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
      ? Object.entries(walk(join(dir, e.name), `${base}${e.name}/`))
      : [[`${base}${e.name}`, readFileSync(join(dir, e.name), 'utf8')]]))
  const before = walk(root)
  const { runner, calls } = baseGit(root, OLD, NEW)
  const out = dispatch(['update', '--preview'], root, runner)
  assert.equal(out.code, 0)
  const ALLOWED = new Set(['rev-parse', 'ls-remote', 'fetch', 'show', 'log', 'merge-base', 'status'])
  const FORBIDDEN = ['update', 'checkout', 'switch', 'config', 'clone', 'init', 'pull']
  for (const call of calls) {
    const parts = call.split(' ')
    assert.equal(parts[0], 'git', `не-git: ${call}`)
    const sub = parts[1] === '-C' ? parts[3] : parts[1]
    assert.ok(ALLOWED.has(sub), `вне allow-list: ${call}`)
    assert.equal(FORBIDDEN.some(f => parts.includes(f)), false, `write-токен в argv: ${call}`)
  }
  assert.deepEqual(walk(root), before) // побайтово равно
})

test('C4-U11 (парсер): реальный вывод ls-remote --symref (sha\tHEAD) разбирается, upToDate сравнение работает', () => {
  const real = 'ref: refs/heads/main\tHEAD\n748bb4e8000000000000000000000000000000ff\tHEAD\n'
  const parsed = parseLsRemoteSymref(real)
  assert.equal(parsed?.ref, 'refs/heads/main')
  assert.equal(parsed?.sha, '748bb4e8000000000000000000000000000000ff')
})

test('C4-U12 (кап): renderPreviewText(r, 2) из 6 значимых — 2 bullets + «и ещё 4»', () => {
  const rep: PreviewReport = { result: 'preview', currentSha: 'a', targetSha: 'b', upToDate: false,
    agents: ['claude'], agentsFrom: 'config', components: { added: [], updated: [{ id: 'x', bits: ['source'] }], removed: [] },
    workflow: { significant: ['s1', 's2', 's3', 's4', 's5', 's6'] }, nextCommand: 'node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts update --agents claude' }
  const text = renderPreviewText(rep, 2)
  assert.match(text, /  - s1\n  - s2\n/)
  assert.match(text, /и ещё 4/)
})

test('новая версия без изменений состава не называется «обновлений нет»', () => {
  const text = renderPreviewText({ result: 'preview', currentSha: 'a', targetSha: 'b', upToDate: false,
    components: { added: [], updated: [], removed: [] } })
  assert.match(text, /состав компонентов не меняется/)
  assert.doesNotMatch(text, /обновлений нет/)
})
