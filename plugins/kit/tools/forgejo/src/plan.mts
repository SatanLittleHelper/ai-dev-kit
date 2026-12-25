import { answerableItems, contextOnlyItems } from './status.mts'
import type { IntakeItem } from './status.mts'

// Детерминированная часть разбора замечаний: контекст для оценки и сборка плана из оценок агента.
// Оценку (класс, правку, причину, ответ) делает агент; раскладку документа делает код.

export const COMMENT_CLASSES = ['valid', 'todo', 'invalid', 'question', 'out-of-scope'] as const
export const CI_CLASSES = ['valid', 'flaky', 'out-of-scope'] as const
export const TODO_WAYS = ['now', 'pr', 'code'] as const

export const CONTEXT_RADIUS = 2
const CONFLICT_PREVIEW_LINES = 60

export interface CodeLine { n: number; text: string; target: boolean }
export interface CodeContext { from: number; to: number; lines: CodeLine[] }

export interface ItemContext extends IntakeItem {
  code: CodeContext | null
  fileDeleted: boolean
}

export interface WorkflowJob { name: string; run: string[] }
export interface Workflow { file: string; jobs: WorkflowJob[] }
export interface ConflictFile { path: string; preview: string }

export interface PlanContext {
  number: number
  title: string
  headRef: string
  baseRef: string
  conflicted: boolean
  branch: { current: string | null; matches: boolean | null }
  items: ItemContext[]
  ci: { state: string; failed: string[]; workflows: Workflow[] }
  conflict: { files: ConflictFile[] } | null
}

export interface Assessment {
  id: string
  class: string
  change?: string
  fix?: string
  why?: string
  reply?: string
  fixed?: boolean
  how?: string
  failed?: string
  resolution?: string
}

export const CI_PREFIX = 'ci:'
export const CONFLICT_ID = 'conflict'

// Две строки вокруг целевой (всего до пяти).
export function codeAround(source: string, position: number): CodeContext | null {
  const all = source.split('\n')
  if (position < 1 || position > all.length) return null
  const from = Math.max(1, position - CONTEXT_RADIUS)
  const to = Math.min(all.length, position + CONTEXT_RADIUS)
  const lines: CodeLine[] = []
  for (let n = from; n <= to; n++) lines.push({ n, text: all[n - 1], target: n === position })
  return { from, to, lines }
}

export function withCode(item: IntakeItem, read: (path: string) => string): ItemContext {
  if (item.kind !== 'thread' || item.path === null || item.position === null) return { ...item, code: null, fileDeleted: false }
  let source: string
  try {
    source = read(item.path)
  } catch {
    return { ...item, code: null, fileDeleted: true }
  }
  return { ...item, code: codeAround(source, item.position), fileDeleted: false }
}

// Лёгкий разбор workflow: имена jobs (ключи второго уровня под `jobs:`) и команды `run:` (одной строкой или блоком `|`/`>`).
export function parseWorkflow(file: string, text: string): Workflow {
  const jobs: WorkflowJob[] = []
  const lines = text.split('\n')
  let inJobs = false
  let current: WorkflowJob | null = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue }
    if (!inJobs) continue
    if (/^\S/.test(line) && !line.startsWith('#')) { inJobs = false; continue }
    const job = /^ {2}([\w.-]+):\s*$/.exec(line)
    if (job) { current = { name: job[1], run: [] }; jobs.push(current); continue }
    const run = /^(\s*)(-\s+)?run:\s*(.*)$/.exec(line)
    if (!run || !current) continue
    const inline = run[3].trim()
    if (inline && !/^[|>][+-]?$/.test(inline)) { current.run.push(inline); continue }
    const indent = run[1].length + (run[2] ? run[2].length : 0)
    const block: string[] = []
    while (index + 1 < lines.length && (lines[index + 1].trim() === '' || lines[index + 1].search(/\S/) > indent)) block.push(lines[++index].trim())
    const command = block.filter(Boolean).join('\n')
    if (command) current.run.push(command)
  }
  return { file, jobs }
}

// Вывод `git merge-tree --write-tree --name-only`: первая строка — oid дерева, дальше пустая строка и имена конфликтных файлов.
export function conflictFilesOf(output: string): string[] {
  const [, ...rest] = output.split('\n')
  const names: string[] = []
  for (const line of rest) {
    if (line.trim() === '') {
      if (names.length > 0) break
      continue
    }
    names.push(line.trim())
  }
  return [...new Set(names)]
}

export const previewOf = (text: string): string => text.split('\n').slice(0, CONFLICT_PREVIEW_LINES).join('\n')

export class PlanError extends Error {}

// Каждый элемент разбора, упавшая проверка и конфликт обязаны иметь оценку; лишних id и неизвестных классов быть не может.
// Непривязанный текст ревьюера (общий комментарий, тело ревью) оценкой не накрывают: он только контекст.
export function validateAssessments(context: PlanContext, assessments: Assessment[]): Map<string, Assessment> {
  const byId = new Map<string, Assessment>()
  const problems: string[] = []
  const contextIds = new Set(contextOnlyItems(context.items).map(item => item.id))
  for (const assessment of assessments) {
    if (byId.has(assessment.id)) problems.push(`оценка ${assessment.id} повторяется`)
    if (contextIds.has(assessment.id)) problems.push(`${assessment.id}: общий комментарий оценивать не нужно — его читают для контекста, ответа он не требует`)
    byId.set(assessment.id, assessment)
  }
  const expected: Array<{ id: string; set: readonly string[] }> = [
    ...answerableItems(context.items).map(item => ({ id: item.id, set: COMMENT_CLASSES })),
    ...context.ci.failed.map(name => ({ id: `${CI_PREFIX}${name}`, set: CI_CLASSES })),
    ...(context.conflict ? [{ id: CONFLICT_ID, set: [] }] : []),
  ]
  for (const { id, set } of expected) {
    const found = byId.get(id)
    if (!found) {
      problems.push(`нет оценки для ${id}`)
      continue
    }
    if (id === CONFLICT_ID) {
      if (!found.resolution?.trim()) problems.push('у оценки conflict нужно поле resolution')
      continue
    }
    if (!set.includes(found.class)) problems.push(`${id}: класс «${found.class}» не из ${set.join('|')}`)
    if (!found.change?.trim()) problems.push(`${id}: нужно поле change`)
    if (!found.why?.trim()) problems.push(`${id}: нужно поле why`)
    const isCi = id.startsWith(CI_PREFIX)
    if (isCi && !found.failed?.trim()) problems.push(`${id}: нужно поле failed (что упало)`)
    if (found.class === 'valid' && !found.fixed && !found.fix?.trim()) problems.push(`${id}: для valid нужно поле fix (или fixed: true)`)
    if (found.class === 'todo') {
      if (!(TODO_WAYS as readonly string[]).includes(found.how ?? '')) problems.push(`${id}: для todo нужно поле how (${TODO_WAYS.join('|')})`)
      if (!found.fix?.trim()) problems.push(`${id}: для todo нужно поле fix`)
    }
    if (!isCi && !found.reply?.trim()) problems.push(`${id}: нужно поле reply`)
  }
  const known = new Set([...expected.map(entry => entry.id), ...contextIds])
  for (const id of byId.keys()) if (!known.has(id)) problems.push(`неизвестный id ${id}`)
  if (problems.length > 0) throw new PlanError(problems.join('\n'))
  return byId
}

type Group = 'conflict' | 'code' | 'separate' | 'reply' | 'ci'

const quoteOf = (text: string): string => text.split('\n').map(line => `> ${line}`).join('\n')
const fence = (lang: string, body: string): string => '```' + lang + '\n' + body + '\n```'
const placeOf = (item: ItemContext): string => `${item.path ?? '?'}:${item.position ?? '?'}`
const langOf = (path: string | null): string => (path?.split('.').pop() ?? '').replace(/^(mts|cts)$/, 'ts')

// Подсветка зависит от языка блока, а агент присылает в fix и diff, и готовый код, и markdown со своими блоками.
function fixBlock(fix: string, lang: string, prose = false): string {
  if (/^\s*(```|~~~)/m.test(fix)) return fix
  // «- текст» с одним пробелом — пункт списка, а не удалённая строка.
  if (/^(@@|\+|-(?! [^ ]))/m.test(fix)) return fence('diff', fix)
  return prose ? fix : fence(lang, fix)
}

function commentGroup(assessment: Assessment): Group {
  if (assessment.class === 'valid' && !assessment.fixed) return 'code'
  if (assessment.class === 'todo') return assessment.how === 'pr' ? 'separate' : 'code'
  return 'reply'
}

function codeBlock(item: ItemContext): string {
  if (item.fileDeleted) return 'файл удалён в этом PR'
  if (!item.code) return ''
  const body = item.code.lines.map(line => `${line.target ? '→' : ' '} ${line.text}`).join('\n')
  return `Код сейчас (\`${item.path}:${item.code.from}-${item.code.to}\`):\n${fence(langOf(item.path), body)}`
}

function commentCard(index: number, item: ItemContext, assessment: Assessment): string {
  const parts = [`### ${index} · ${placeOf(item)} · @${item.author} · \`${assessment.class}\``]
  if (item.stale) parts.push('_код изменился с момента комментария_')
  parts.push(quoteOf(item.quote))
  const code = codeBlock(item)
  if (code) parts.push(code)
  if (assessment.class === 'valid' && assessment.fixed) parts.push('**Правка:** не требуется')
  else if (commentGroup(assessment) !== 'reply') parts.push(`**Правка:**\n${fixBlock(assessment.fix ?? '', langOf(item.path), assessment.how === 'pr')}`)
  parts.push(`**Почему:** ${assessment.why}\n**Ответ:** ${assessment.reply}`)
  return parts.join('\n\n')
}

const contextLabel = (item: ItemContext): string => (item.kind === 'issue' ? 'общий комментарий' : 'тело ревью')

// Непривязанный текст ревьюера: карточка без оценки и без «Ответ» — по нему ничего не постим.
function contextCard(item: ItemContext): string {
  return [`### ${contextLabel(item)} · @${item.author}`, quoteOf(item.quote), '_Только контекст: разбираем по построчным комментариям, ответа не публикуем._'].join('\n\n')
}

function ciCard(name: string, assessment: Assessment): string {
  const parts = [`### CI · ${name} · \`${assessment.class}\``, `**Что упало:** ${assessment.failed}`]
  if (assessment.class === 'flaky') parts.push('**Правка:** перезапустить CI')
  else if (assessment.class === 'valid') parts.push(`**Правка:**\n${fixBlock(assessment.fix ?? '', '')}`)
  parts.push(`**Почему:** ${assessment.why}`)
  return parts.join('\n\n')
}

function conflictCard(context: PlanContext, assessment: Assessment): string {
  const files = (context.conflict?.files ?? []).map(file => `- \`${file.path}\``).join('\n')
  return [`### Конфликт · ${context.headRef} ← ${context.baseRef}`, `**Файлы:**\n${files}`, `**Решение:** ${assessment.resolution}`, `**Предложение:** влить \`origin/${context.baseRef}\` в \`${context.headRef}\` и решить конфликты`].join('\n\n')
}

export function renderPlan(context: PlanContext, assessments: Map<string, Assessment>): string {
  const rows: string[] = []
  const groups: Record<Group, string[]> = { conflict: [], code: [], separate: [], reply: [], ci: [] }
  const remarks = answerableItems(context.items)
  const contextOnly = contextOnlyItems(context.items)
  let code = 0
  let separate = 0
  let replyOnly = 0
  let nothing = 0

  if (context.conflict) {
    const assessment = assessments.get(CONFLICT_ID) as Assessment
    rows.push(`| Конфликт | ${context.headRef} ← ${context.baseRef} | | | влить ${context.baseRef} и решить конфликты |`)
    groups.conflict.push(conflictCard(context, assessment))
    code++
  }
  remarks.forEach((item, at) => {
    const assessment = assessments.get(item.id) as Assessment
    const group = commentGroup(assessment)
    groups[group].push(commentCard(at + 1, item, assessment))
    rows.push(`| ${at + 1} | ${placeOf(item)} | @${item.author} | ${assessment.class} | ${assessment.change} |`)
    if (group === 'code') code++
    else if (group === 'separate') separate++
    else replyOnly++
  })
  for (const name of context.ci.failed) {
    const assessment = assessments.get(`${CI_PREFIX}${name}`) as Assessment
    groups.ci.push(ciCard(name, assessment))
    rows.push(`| CI | ${name} | | ${assessment.class} | ${assessment.change} |`)
    if (assessment.class === 'valid') code++
    else nothing++
  }

  const ci = context.ci.failed.length > 0 ? ` · ${context.ci.failed.length} CI` : ''
  const general = contextOnly.length > 0 ? ` · контекст: ${contextOnly.length}` : ''
  const head = [
    `# PR #${context.number} · ${remarks.length} замечаний${general}${ci}${context.conflict ? ' · конфликт' : ''}`,
    `Правим код: ${code}${separate > 0 ? ` · Отдельным PR: ${separate}` : ''} · Только ответ: ${replyOnly} · Ничего не меняем: ${nothing}`,
    '',
    '| # | Где | Кто | Класс | Что делаем |',
    '|---|-----|-----|-------|------------|',
    ...rows,
  ].join('\n')

  const section = (title: string, cards: string[]): string => (cards.length === 0 ? '' : `\n\n## ${title} (${cards.length})\n\n${cards.join('\n\n')}`)
  return `${head}${section('Конфликт', groups.conflict)}${section('Правим код', groups.code)}${section('Отдельным PR', groups.separate)}${section('Только ответ', groups.reply)}${section('CI', groups.ci)}${section('Контекст ревью', contextOnly.map(contextCard))}\n`
}
