import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveAgents, SUBMODULE } from './update-config.mts'
import { detectAgents } from './doctor/agents.mts'
import { isObject, type Agent } from './types.mts'
import type { Runner, RunResult } from './update.mts'

export type PreviewReport = {
  result: 'preview' | 'blocked'
  reason?: string
  currentSha?: string
  targetSha?: string
  upToDate?: boolean
  agents?: Agent[]
  agentsFrom?: 'config' | 'files'
  components?: { added: string[]; updated: { id: string; bits: string[] }[]; removed: string[] }
  workflow?: { significant: string[]; rewritten?: boolean; note?: string }
  nextCommand?: string
}
const blocked = (reason: string): PreviewReport => ({ result: 'blocked', reason })

// `ls-remote --symref origin HEAD` → `ref: refs/heads/<b>\tHEAD` + `<sha>\trefs/heads/<b>`.
export function parseLsRemoteSymref(stdout: string): { ref: string; sha: string } | undefined {
  const lines = stdout.split('\n')
  const m = lines.find(l => l.startsWith('ref:'))?.match(/^ref:\s*(\S+)\s+HEAD$/)
  if (!m) return undefined
  const ref = m[1]
  // Реальный вывод: sha-строка ссылается на ЗАПРОШЕННЫЙ паттерн (`<sha>\tHEAD`), symref-цель — только в ref:-строке.
  const shaLine = lines.find(l => {
    const [shaPart, refPart] = l.split('\t')
    return !l.startsWith('ref:') && shaPart !== undefined && shaPart !== '' && (refPart === 'HEAD' || refPart === ref)
  })
  const sha = shaLine?.split('\t')[0]
  return sha ? { ref, sha } : undefined
}

const REG_PATH = 'registry/components.json'

// тот же JSON-гейт, что `loadRegistry`, но вход — текст из `git show` (fs не читаем; loadRegistry НЕ переиспользуем — он читает диск).
export function parseRegistryText(text: string): { ok: true; entries: unknown[] } | { ok: false; message: string } {
  let doc: unknown
  try { doc = JSON.parse(text) } catch (error) { return { ok: false, message: `JSON не разбирается (${(error as Error).message})` } }
  if (!isObject(doc)) return { ok: false, message: 'корень должен быть объектом' }
  if (doc.version === undefined) return { ok: false, message: 'отсутствует поле version' }
  if (!Array.isArray(doc.components)) return { ok: false, message: 'components должен быть массивом' }
  return { ok: true, entries: doc.components }
}
const byId = (entries: unknown[]): Map<string, Record<string, unknown>> =>
  new Map(entries.filter(isObject).map(e => [String(e.id), e as Record<string, unknown>]))

export function diffComponents(oldE: unknown[], newE: unknown[]): NonNullable<PreviewReport['components']> {
  const o = byId(oldE); const n = byId(newE)
  const bits = (a: Record<string, unknown>, b: Record<string, unknown>): string[] => {
    const out: string[] = []
    if (JSON.stringify(a.source) !== JSON.stringify(b.source)) out.push('source') // включает source.sha внешних пинов
    if (JSON.stringify(a.delivery) !== JSON.stringify(b.delivery)) out.push('delivery')
    return out
  }
  return {
    added: [...n.keys()].filter(id => !o.has(id)),
    removed: [...o.keys()].filter(id => !n.has(id)),
    updated: [...n.keys()].filter(id => o.has(id)).map(id => ({ id, bits: bits(o.get(id)!, n.get(id)!) })).filter(u => u.bits.length),
  }
}

// Полные сигнатуры областей доставки из preamble тест-плана (пути в git — от корня submodule-репа).
const INSTALLER_RE = /^mods\/install-.*\.sh$/
const isSignificantPath = (p: string): boolean =>
  p.startsWith('rules/') || p.startsWith('plugins/kit/skills/') || p.startsWith('plugins/kit/tools/flow/')
  || p.startsWith('plugins/pr-flow') || p.startsWith('mods/pr-flow')
  || p === 'setup.sh' || p === 'dependencies/install.sh'
  || INSTALLER_RE.test(p) || p.startsWith('defaults/install-')

// `%s` субъект НЕ содержит путей → берём `--name-only` и парсим блоки: `__C__<subject>\n<paths…>\n\n`.
function parseNameOnlyLog(stdout: string): { subject: string; paths: string[] }[] {
  return stdout.split('__C__').slice(1).map(chunk => {
    const [head, ...rest] = chunk.split('\n')
    return { subject: head.trim(), paths: rest.map(l => l.trim()).filter(Boolean) }
  }).filter(b => b.subject)
}

export function workflowOf(current: string, target: string, G: (...a: string[]) => RunResult): NonNullable<PreviewReport['workflow']> {
  const mb = G('merge-base', current, target)
  const base = mb.code === 0 && mb.stdout.trim() ? mb.stdout.trim() : current
  const rewritten = base !== current
  const lg = G('log', `${base}..${target}`, '--name-only', '--format=__C__%s')
  if (lg.code !== 0) return { significant: [], ...(rewritten ? { rewritten: true } : {}), note: 'история недоступна' }
  const significant = parseNameOnlyLog(lg.stdout).filter(b => b.paths.some(isSignificantPath)).map(b => b.subject)
  return { significant, ...(rewritten ? { rewritten: true } : {}) }
}

export function previewUpdate(root: string, runner: Runner): PreviewReport {
  const kit = join(root, SUBMODULE)
  const G = (...args: string[]): RunResult => runner.run('git', ['-C', kit, ...args], root)
  const current = existsSync(join(kit, '.git')) ? G('rev-parse', 'HEAD').stdout.trim() : ''
  if (!current) return blocked(`не удалось определить текущую версию submodule (rev-parse HEAD): применение не начиналось`)

  const lr = G('ls-remote', '--symref', 'origin', 'HEAD')
  if (lr.code !== 0) return blocked(`источник версий недоступен (ls-remote): ${lr.stderr.trim()}; применение не начиналось`)
  const sym = parseLsRemoteSymref(lr.stdout)
  if (!sym) return blocked(`источник версий недоступен (ls-remote): неожиданный вывод; применение не начиналось`)
  const target = sym.sha

  const chosen = resolveAgents(root) // превью: список ТОЛЬКО из проекта, без options.agents
  const agents = chosen ?? detectAgents(root)
  const agentsFrom: 'config' | 'files' = chosen ? 'config' : 'files'
  const nextCommand = `kit update --agents ${agents.join(',')}`

  if (target === current) {
    return { result: 'preview', currentSha: current, targetSha: target, upToDate: true, agents, agentsFrom,
      components: { added: [], updated: [], removed: [] }, workflow: { significant: [] }, nextCommand }
  }

  // fetch/show/workflow/registry — после того как источник прочитан (upToDate рано вернул выше).
  const fetch = G('fetch', 'origin', target)
  if (fetch.code !== 0) return blocked(`источник версий недоступен (fetch): ${fetch.stderr.trim()}; применение не начиналось`)
  const readRegistry = (ref: string): { entries: unknown[] } | { error: string } => {
    const s = G('show', `${ref}:${REG_PATH}`)
    if (s.code !== 0) return { error: `git show ${ref}:${REG_PATH} → ${s.stderr.trim() || 'код ' + s.code}` }
    const parsed = parseRegistryText(s.stdout)
    return parsed.ok ? { entries: parsed.entries } : { error: `${REG_PATH}: ${parsed.message}` }
  }
  const oldReg = readRegistry(current)
  if ('error' in oldReg) return blocked(`не удалось прочитать ${REG_PATH}: ${oldReg.error}; применение не начиналось`)
  const newReg = readRegistry(target)
  if ('error' in newReg) return blocked(`не удалось прочитать ${REG_PATH}: ${newReg.error}; применение не начиналось`)
  const components = diffComponents(oldReg.entries, newReg.entries)
  return { result: 'preview', currentSha: current, targetSha: target, upToDate: false, agents, agentsFrom,
    components, workflow: workflowOf(current, target, G), nextCommand }
}

// C6(Task 3): маркерный срез AGENTS.md — между START/END пишутся байты блока из before-образа;
// внеблоковый текст текущего файла сохраняется; правки ВНУТРИ блока отбрасываются намеренно (контракт маркера).
export function sliceBlock(start: string, end: string, current: string, beforeImage: string): string | undefined {
  const cs = current.indexOf(start); const ce = current.indexOf(end, cs)
  if (cs < 0 || ce < cs) return undefined // нет маркеров в текущем — не режем (skipped)
  const bs = beforeImage.indexOf(start); const be = beforeImage.indexOf(end, bs)
  if (bs < 0 || be < bs) return undefined // нет блока в before-образе — тем более нечего вшивать
  return current.slice(0, cs) + beforeImage.slice(bs, be + end.length) + current.slice(ce + end.length)
}

export function renderPreviewText(r: PreviewReport, cap = 5): string {
  if (r.result === 'blocked') return `результат: blocked\n${r.reason}\n`
  const lines = [
    `результат: preview`,
    `текущая: ${r.currentSha}`,
    `целевая: ${r.targetSha}`,
    `агенты: ${(r.agents ?? []).join(', ')} (${r.agentsFrom === 'config' ? 'из kit.agents' : 'по файлам проекта'})`,
  ]
  const c = r.components ?? { added: [], updated: [], removed: [] }
  if (r.upToDate || (!c.added.length && !c.updated.length && !c.removed.length)) {
    lines.push('обновлений нет') // upToDate/пустые — заголовков групп НЕТ (держит U2 doesNotMatch)
  } else {
    if (c.added.length) lines.push(`добавятся: ${c.added.join(', ')}`)
    if (c.updated.length) lines.push('обновятся:', ...c.updated.map(u => `  - ${u.id} (${u.bits.join(', ')})`))
    if (c.removed.length) lines.push(`исчезнут: ${c.removed.join(', ')}`)
  }
  const sig = r.workflow?.significant ?? []
  if (r.workflow?.note) lines.push(`workflow: ${r.workflow.note}`)
  else if (sig.length) {
    lines.push(`workflow (${r.workflow?.rewritten ? 'история переписана, показаны последние; ' : ''}существенные изменения):`)
    for (const s of sig.slice(0, cap)) lines.push(`  - ${s}`)
    if (sig.length > cap) lines.push(`  …и ещё ${sig.length - cap}`)
  }
  lines.push(`Применение: ${r.nextCommand}`)
  return `${lines.join('\n')}\n`
}
