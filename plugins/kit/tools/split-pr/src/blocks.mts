import { detect, parseRemote } from '../../forgejo/src/remote.mts'
import { splitKinds } from './files.mts'

export const CAP = 15

export interface PlanBlock {
  commitMessage: string
  reason: string
  files: string[]
  notes?: Record<string, string>
  capExceededReason?: string | null
}

export function checkPlan(input: unknown, files: string[]): string[] {
  if (!Array.isArray(input) || !input.length) return ['Ожидается непустой массив блоков.']
  const problems: string[] = []
  const owner = new Map<string, number>()
  const known = new Set(files)
  input.forEach((block: Partial<PlanBlock>, i) => {
    const name = `Блок ${i + 1}`
    if (typeof block?.commitMessage !== 'string' || !block.commitMessage.trim()) problems.push(`${name}: пустое сообщение коммита.`)
    else if (/[\r\n]/.test(block.commitMessage)) problems.push(`${name}: сообщение коммита должно быть одной строкой.`)
    const text = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string'
    if (!text(block?.reason) || !text(block?.capExceededReason) || !Object.values(block?.notes ?? {}).every(text)) {
      problems.push(`${name}: reason, capExceededReason и notes должны быть строками.`)
      return
    }
    if (!Array.isArray(block?.files) || !block.files.length || !block.files.every(path => typeof path === 'string')) {
      problems.push(`${name}: нет файлов.`)
      return
    }
    for (const path of block.files) {
      if (!known.has(path)) problems.push(`${name}: файла нет в diff: ${path}`)
      else if (owner.has(path)) problems.push(`${name}: файл уже в блоке ${owner.get(path)}: ${path}`)
      owner.set(path, i + 1)
    }
    const logic = splitKinds(block.files).logic.length
    if (logic > CAP && !block.capExceededReason?.trim()) {
      problems.push(`${name}: ${logic} logic-файлов при лимите ${CAP}; укажите capExceededReason.`)
    }
  })
  const missing = files.filter(path => !owner.has(path))
  if (missing.length) problems.push(`Файлы не попали ни в один блок: ${missing.join(', ')}`)
  return problems
}

// from — сколько блоков с коммитом уже есть перед новыми.
export function layout(source: string, base: string, from: number, count: number) {
  const branch = (index: number): string => (index === 1 ? source : `${source}-${index}`)
  return Array.from({ length: count }, (_, i) => {
    const index = from + i + 1
    return { index, branch: branch(index), baseBranch: index === 1 ? base : branch(index - 1) }
  })
}

export function prRoute(url: string, hasToken: boolean, hasGh: boolean): 'github' | 'forgejo' | 'manual' {
  const host = parseRemote(url)?.host.split(':')[0].toLowerCase()
  if (host === 'github.com' || host === 'ssh.github.com') return hasGh ? 'github' : 'manual'
  return hasToken && detect(url) ? 'forgejo' : 'manual'
}

const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll('\n', ' ')

export function renderPlan(blocks: { index: number; branch: string; baseBranch: string }[], input: PlanBlock[], renames: Record<string, string> = {}): string {
  const lines = ['# План разбиения', '', '| # | Ветка | База | Сообщение коммита | Logic | Assets |', '|---|---|---|---|---|---|']
  blocks.forEach(({ index, branch, baseBranch }, i) => {
    const kinds = splitKinds(input[i].files)
    lines.push(`| ${index} | ${cell(branch)} | ${cell(baseBranch)} | ${cell(input[i].commitMessage)} | ${kinds.logic.length} | ${kinds.assets.length} |`)
  })
  blocks.forEach(({ index }, i) => {
    const { commitMessage, reason, files, notes, capExceededReason } = input[i]
    const kinds = splitKinds(files)
    lines.push('', `## Блок ${index}`, '', reason ?? '', '', `Commit: \`${commitMessage}\``)
    if (kinds.logic.length > CAP) lines.push('', `**Лимит превышен:** ${capExceededReason}`)
    lines.push('', '| # | Файл | Вид | Примечание |', '|---|---|---|---|')
    const rows = [...kinds.logic.map(path => [path, 'logic']), ...kinds.assets.map(path => [path, 'asset'])]
    rows.forEach(([path, kind], row) => lines.push(`| ${row + 1} | ${cell(path)} | ${kind} | ${cell([Object.hasOwn(renames, path) && `переименован из ${renames[path]}`, notes && Object.hasOwn(notes, path) && notes[path]].filter(Boolean).join('; '))} |`))
  })
  return `${lines.join('\n')}\n`
}
