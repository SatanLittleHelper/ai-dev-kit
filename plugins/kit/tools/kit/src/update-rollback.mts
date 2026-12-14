// C6: журнал состояний `kit update` («до/после») и откат к предыдущему состоянию.
// Журнал — gitignored `tmp/kit-update/`, кольцо 3 finished-прогонов; пишет его код C6+: before-фазу —
// родительский вызов `update` ДО движения submodule (read-only наблюдения), after-фазу — дочерний процесс
// в самом конце применения. Прогон, не сдвинувший submodule, своей точкой отката не становится.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { KIT_CLI } from './install/confirm.mts'
import { SUBMODULE, channelPluginIds, parseCodexConfig } from './update-config.mts'
import { isObject, type Agent } from './types.mts'

export const JOURNAL_DIR = 'tmp/kit-update'
// Снимковые ключи — ОДНА статика из 8 путей: вселенная projectArtifacts трёх адаптеров (settings/hooks/
// config.toml/opencode.jsonc/AGENTS.md/CLAUDE.md) ⊆ она же, плюс .gitignore установочного скрипта и
// dev-conventions merge-скрипта. Ключей вне списка журнал не заводит (файлы «мимо 8» — вне гарантий отката).
export const UNDO_PATHS = ['.claude/settings.json', '.codex/hooks.json', '.codex/config.toml', 'opencode.jsonc', '.claude/dev-conventions.json', '.gitignore', 'AGENTS.md', 'CLAUDE.md']
const ABSENT = 'ABSENT'

export type Manifest = {
  runId: string
  afterSha?: string
  agents: Agent[]
  pluginIdsBefore: string[]
  pluginIdsAfter?: string[]
  registryBefore: string
  registryAfter?: string
  before: Record<string, string>
  after?: Record<string, string>
  finished: boolean
}

function writeAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}
const readOrAbsent = (root: string, rel: string): string => {
  const p = join(root, rel)
  return existsSync(p) ? readFileSync(p, 'utf8') : ABSENT
}
const registryPath = (root: string): string => {
  const p = join(root, SUBMODULE, 'registry', 'components.json')
  return existsSync(p) ? readFileSync(p, 'utf8') : ABSENT
}
// Ключи снимка — объединение before/after-карт манифеста (продюсер держит 8 статики; сид может нести и
// будущий чужой путь — откат идёт по ключам манифеста, «вне 8» файлов не выдумывает).
const snapshotKeys = (man: Manifest): string[] => [...new Set([...Object.keys(man.before ?? {}), ...Object.keys(man.after ?? {})])].sort()
function idsInSnapshot(images: Record<string, string>, agent: 'claude' | 'codex'): string[] {
  try {
    const plugins = agent === 'claude'
      ? JSON.parse(images['.claude/settings.json']).enabledPlugins
      : parseCodexConfig(images['.codex/config.toml']).plugins
    return isObject(plugins) ? Object.keys(plugins) : []
  } catch {
    return []
  }
}

// Before-фаза: родитель `update` (диск ещё старый, ни одной записи в дерево проекта — только журнал).
export function writeBefore(root: string, before: string, agents: Agent[]): { runId?: string; skipped?: string } {
  if (!before) return { skipped: 'submodule без .git: журнал не пишется' }
  const images: Record<string, string> = {}
  for (const rel of UNDO_PATHS) images[rel] = readOrAbsent(root, rel)
  const man: Manifest = {
    runId: before, agents, finished: false,
    pluginIdsBefore: channelPluginIds(root, agents), registryBefore: registryPath(root), before: images,
  }
  // в образах — конфиги агентов целиком: журнал не должен попасть в коммит проекта
  writeAtomic(join(root, JOURNAL_DIR, '.gitignore'), '*\n')
  writeAtomic(join(root, JOURNAL_DIR, before, 'manifest.json'), `${JSON.stringify(man, null, 2)}\n`)
  return { runId: before }
}

// After-фаза: дочерний процесс в конце apply — финальные байты (ранний снимок теряет c6Late/autoUpdate-паттерн).
export function appendAfter(root: string, runId: string, after: string): void {
  const file = join(root, JOURNAL_DIR, runId, 'manifest.json')
  if (!existsSync(file)) return // родитель до-C6 (без before-фазы) — after писать некуда
  const man = JSON.parse(readFileSync(file, 'utf8')) as Manifest
  if (runId === after) return foldIntoPrevious(root, man)
  man.after = {}
  for (const rel of UNDO_PATHS) man.after[rel] = readOrAbsent(root, rel)
  man.afterSha = after
  man.registryAfter = registryPath(root)
  man.pluginIdsAfter = channelPluginIds(root, man.agents)
  man.finished = true
  writeAtomic(file, `${JSON.stringify(man, null, 2)}\n`)
  ringKeep(root)
}

// Повторный прогон (доделать упавшее или «на всякий случай») не двигает submodule: откатывать по нему нечего.
// Его записи приписываются прогону, который сдвинул версию, но только там, где между прогонами файл не правили.
function foldIntoPrevious(root: string, repeat: Manifest): void {
  rmSync(join(root, JOURNAL_DIR, repeat.runId), { recursive: true, force: true })
  const base = listRuns(root).filter(run => run.afterSha === repeat.runId).at(-1)
  const after = base?.after
  if (!base || !after) return
  const channels = ['claude', 'codex'] as const
  const selected = channels.filter(agent => repeat.agents.includes(agent)).flatMap(agent => idsInSnapshot(after, agent))
  const unselected = channels.filter(agent => !repeat.agents.includes(agent)).flatMap(agent => idsInSnapshot(after, agent))
  const retained = (base.pluginIdsAfter ?? []).filter(id => !selected.includes(id) || unselected.includes(id))
  for (const rel of UNDO_PATHS) {
    if ((repeat.before[rel] ?? ABSENT) === (after[rel] ?? ABSENT)) after[rel] = readOrAbsent(root, rel)
  }
  base.pluginIdsAfter = [...new Set([...retained, ...channelPluginIds(root, repeat.agents)])]
  base.agents = [...new Set([...base.agents, ...repeat.agents])]
  writeAtomic(join(root, JOURNAL_DIR, base.runId, 'manifest.json'), `${JSON.stringify(base, null, 2)}\n`)
}

export function listRuns(root: string): Manifest[] {
  const dir = join(root, JOURNAL_DIR)
  if (!existsSync(dir)) return []
  const rows: { man: Manifest; t: number }[] = []
  for (const name of readdirSync(dir)) {
    const file = join(dir, name, 'manifest.json')
    try {
      const man = JSON.parse(readFileSync(file, 'utf8')) as Manifest
      if (man.finished === true) rows.push({ man, t: statSync(file).mtimeMs }) // незаконченный прогон (убит между фазами) — не кандидат отката
    } catch { /* мусор/недописанный — игнор */ }
  }
  return rows.sort((a, b) => a.t - b.t || a.man.runId.localeCompare(b.man.runId)).map(x => x.man) // tie-break mtimeMs+runId
}

function ringKeep(root: string): void {
  const dir = join(root, JOURNAL_DIR)
  const finished = readdirSync(dir)
    .map(n => ({ n, file: join(dir, n, 'manifest.json') }))
    .filter(x => { try { return (JSON.parse(readFileSync(x.file, 'utf8')) as Manifest).finished === true } catch { return false } })
    .map(x => ({ n: x.n, t: statSync(x.file).mtimeMs }))
    .sort((a, b) => b.t - a.t || b.n.localeCompare(a.n))
  for (const { n } of finished.slice(3)) rmSync(join(dir, n), { recursive: true, force: true })
}

// Откат по границам: offline, без агентского CLI.
import type { Runner } from './update.mts'
import { parseRegistryText, sliceBlock } from './update-preview.mts'
import { END as AGENTS_END, START as AGENTS_START } from './adapters/agents-md.mts'

export type RollbackBoundary = { kind: 'submodule' | 'file' | 'versions' | 'added', path?: string, status: string, reason?: string }
export type RollbackReport = {
  result: 'ok' | 'partial' | 'blocked'
  preview?: boolean
  reason?: string
  beforeSha?: string
  afterSha?: string
  plan: { unsupported: string[], affected: string[] }
  boundaries: RollbackBoundary[]
  remaining: string[]
}
const MANUAL = `вручную: git -C ${SUBMODULE} checkout <sha> и ${KIT_CLI} install`

// Пины внешних компонентов (для unchanged/unsupported): стабильная строковая проекция.
export function externalPins(registryText: string): string[] {
  const parsed = parseRegistryText(registryText)
  if (!parsed.ok) return []
  return parsed.entries
    .filter(e => (e as { kind?: string }).kind === 'external-plugin')
    .map(e => {
      const s = (e as { source?: { url?: string; sha?: string } }).source ?? {}
      return `${(e as { id?: string }).id}@${s.url ?? ''}@${s.sha ?? ''}`
    })
    .sort()
}

type UndoOutcome = 'restored' | 'unchanged' | 'skipped' | 'added' | 'absent'

function classify(root: string, man: Manifest, rel: string): UndoOutcome {
  const b = man.before[rel] ?? ABSENT
  const a = man.after?.[rel] ?? ABSENT
  if (b === ABSENT && a === ABSENT) return 'absent' // чужой канал: границу НЕ эмитим (иначе вечный ложный partial)
  if (b === ABSENT) return 'added' // добавлено обновлением: не пишем и не удаляем
  const target = join(root, rel)
  const current = existsSync(target) ? readFileSync(target, 'utf8') : ABSENT
  if (current === b) return 'unchanged' // уже откатано повтором (R2 «повтор — unchanged») — без ложного skipped про nonexistent правку
  if (current === a) return 'restored' // не тронут после прогона — побайтовый возврат законен и для AGENTS.md (live-кейс: before без маркеров)
  if (rel === 'AGENTS.md' && current !== ABSENT) {
    // правился после применения: только маркерный срез (внеблоковые правки сохраняются), иначе skipped
    const cut = sliceBlock(AGENTS_START, AGENTS_END, current, b)
    if (cut !== undefined) return cut === current ? 'unchanged' : 'restored'
  }
  return 'skipped'
}

function addedPluginIds(man: Manifest): string[] {
  return (man.pluginIdsAfter ?? []).filter(id => !(man.pluginIdsBefore ?? []).includes(id))
}

function planOf(root: string, man: Manifest): { unsupported: string[]; affected: string[] } {
  const unsupported: string[] = []
  const affected: string[] = [`submodule → ${man.runId}`]
  for (const rel of snapshotKeys(man)) {
    const o = classify(root, man, rel)
    if (o === 'added') unsupported.push(`файл ${rel} добавлен обновлением — откат не удаляет`)
    else if (o !== 'absent') affected.push(rel)
  }
  for (const id of addedPluginIds(man)) unsupported.push(`плагин ${id} добавлен обновлением — откат не удаляет`)
  if (man.agents.some(a => a === 'claude' || a === 'codex')) {
    const pinsSame = JSON.stringify(externalPins(man.registryBefore)) === JSON.stringify(externalPins(man.registryAfter ?? man.registryBefore))
      && JSON.stringify([...(man.pluginIdsBefore ?? [])].sort()) === JSON.stringify([...(man.pluginIdsAfter ?? man.pluginIdsBefore ?? [])].sort())
    if (!pinsSame) unsupported.push('версии внешних плагинов (claude/codex) — понижающей argv нет, плагин-клон маркетплейса следует HEAD; откат не откачивает')
  }
  return { unsupported, affected }
}

export function rollback(root: string, runner: Runner, opts: { preview: boolean }): { report: RollbackReport; code: 0 | 1 | 2 } {
  const blocked = (reason: string): { report: RollbackReport; code: 0 | 1 | 2 } =>
    ({ report: { result: 'blocked', reason, plan: { unsupported: [], affected: [] }, boundaries: [], remaining: [] }, code: 2 })
  const runs = listRuns(root)
  if (!runs.length) return blocked(`нет сохранённого журнала обновления (откат покрывает только обновления, сдвинувшие версию кита с поддержкой отката; ${MANUAL}); откат не начинался`)
  const kit = join(root, SUBMODULE)
  if (!existsSync(join(kit, '.git'))) return blocked(`submodule не инициализирован (${SUBMODULE}/.git отсутствует): откат не начинался; ${MANUAL}`)
  const man = runs.at(-1)!
  const plan = planOf(root, man)
  const current = runner.run('git', ['-C', kit, 'rev-parse', 'HEAD'], root).stdout.trim()
  const boundaries: RollbackBoundary[] = []
  const remaining: string[] = []

  const subStatus = current === man.runId ? 'unchanged' : 'restored'
  if (opts.preview) {
    for (const rel of snapshotKeys(man)) {
      const o = classify(root, man, rel)
      if (o === 'absent') continue
      boundaries.push({ kind: 'file', path: rel, status: o })
    }
    boundaries.push({ kind: 'submodule', status: subStatus, reason: `план: checkout ${man.runId}` })
    for (const id of addedPluginIds(man)) boundaries.push({ kind: 'added', path: id, status: 'unsupported', reason: 'добавлено обновлением — откат не удаляет' })
    if (man.agents.some(a => a === 'claude' || a === 'codex')) {
      const versionsUnsupported = plan.unsupported.some(u => u.startsWith('версии'))
      boundaries.push({ kind: 'versions', status: versionsUnsupported ? 'unsupported' : 'unchanged' })
      if (versionsUnsupported) remaining.push(`версии плагинов — только вручную агентскими средствами; кит не откачивает (${MANUAL})`)
    }
    for (const u of plan.unsupported.filter(x => !x.startsWith('версии'))) remaining.push(u)
    // preview: код 0 — план построен (spec R3 + решение плана); blocked выше дают 2
    return { report: { result: 'ok', preview: true, beforeSha: man.runId, afterSha: man.afterSha, plan, boundaries, remaining }, code: 0 }
  }

  // apply: граница 1 — первой; отказ обрывает («откат не начинался»), границы 2–3 не исполняются
  if (current !== man.runId) {
    const r = runner.run('git', ['-C', kit, 'checkout', man.runId], root)
    if (r.code !== 0) return blocked(`git checkout ${man.runId} → ${r.stderr.trim() || 'код ' + r.code}: откат не начинался; ${MANUAL}`)
    boundaries.push({ kind: 'submodule', status: 'restored' })
  } else boundaries.push({ kind: 'submodule', status: 'unchanged' })

  for (const rel of snapshotKeys(man)) {
    const o = classify(root, man, rel)
    if (o === 'absent') continue
    if (o === 'added') { boundaries.push({ kind: 'file', path: rel, status: 'unsupported', reason: 'добавлено обновлением — не удаляется' }); continue }
    if (o === 'skipped') {
      boundaries.push({ kind: 'file', path: rel, status: 'skipped', reason: rel === 'AGENTS.md' ? 'маркерный блок не найден (или файл правлен) — не трогаем' : 'файл правился после обновления — правки сохранены' })
      remaining.push(`${rel}: сверьте правки вручную (before/after-образы в ${JOURNAL_DIR}/${man.runId})`)
      continue
    }
    if (o === 'restored') {
      let payload = man.before[rel]
      if (rel === 'AGENTS.md') {
        const cur = existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : ABSENT
        if (cur !== (man.after?.[rel] ?? ABSENT) && cur !== ABSENT) payload = sliceBlock(AGENTS_START, AGENTS_END, cur, man.before[rel])! // edited-since-apply (classify уже гарантировал наличие среза)
      }
      writeAtomic(join(root, rel), payload)
    }
    boundaries.push({ kind: 'file', path: rel, status: o })
  }
  for (const id of addedPluginIds(man)) boundaries.push({ kind: 'added', path: id, status: 'unsupported', reason: 'добавлено обновлением — откат не удаляет' })
  if (man.agents.some(a => a === 'claude' || a === 'codex')) {
    const versionsUnsupported = plan.unsupported.some(u => u.startsWith('версии'))
    boundaries.push({ kind: 'versions', status: versionsUnsupported ? 'unsupported' : 'unchanged' })
    if (versionsUnsupported) remaining.push('версии плагинов — только вручную агентскими средствами; кит не откачивает')
  }
  // частичность = ровно неоткаченные границы; все plan.unsupported (версии/added id/added файлы) стали границами
  const partial = boundaries.some(b => b.status === 'skipped' || b.status === 'unsupported')
  const result: RollbackReport['result'] = partial ? 'partial' : 'ok'
  return { report: { result, beforeSha: man.runId, afterSha: man.afterSha, plan, boundaries, remaining }, code: partial ? 1 : 0 }
}
