// Изменяем только значения выбранного шага, сохраняя исходные пробелы и переносы.
export function updateStepText(text: string, id: string, ticket: string, folder: string | null, updateTicket: boolean): string {
  const changes: Record<string, unknown> = { stepFolder: folder }
  if (updateTicket) changes.ticket = ticket
  return updateStepFields(text, id, changes)
}

export function updateStepFields(text: string, id: string | number, changes: Record<string, unknown>): string {
  type Node = { start: number; end: number; value: unknown; members?: Map<string, Node>; items?: Node[] }
  let pos = 0
  const whitespace = () => { while (/\s/.test(text[pos] ?? '') && pos < text.length) pos++ }
  function parse(): Node {
    whitespace()
    const start = pos
    if (text[pos] === '{') {
      pos++; whitespace()
      const members = new Map<string, Node>()
      while (text[pos] !== '}') {
        const key = parse(); whitespace(); pos++
        members.set(key.value as string, parse()); whitespace()
        if (text[pos] !== ',') break
        pos++; whitespace()
      }
      pos++
      return { start, end: pos, value: undefined, members }
    }
    if (text[pos] === '[') {
      pos++; whitespace()
      const items: Node[] = []
      while (text[pos] !== ']') {
        items.push(parse()); whitespace()
        if (text[pos] !== ',') break
        pos++; whitespace()
      }
      pos++
      return { start, end: pos, value: undefined, items }
    }
    if (text[pos] === '"') {
      pos++
      while (pos < text.length) {
        if (text[pos] === '\\') { pos += 2; continue }
        if (text[pos++] === '"') break
      }
    } else {
      while (pos < text.length && !/[\s,}\]]/.test(text[pos])) pos++
    }
    return { start, end: pos, value: JSON.parse(text.slice(start, pos)) }
  }
  const root = parse()
  const items = root.members?.get('steps')?.items
  const step = typeof id === 'number' ? items?.[id] : items?.find(item => item.members?.get('id')?.value === id)
  if (!step?.members) throw new Error(`Шаг ${id} отсутствует в тексте состояния.`)
  const edits: { start: number; end: number; replacement: string }[] = []
  function patchObject(object: Node, updates: Record<string, unknown>): void {
    const additions: string[] = []
    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined) continue
      const node = object.members?.get(key)
      if (!node) {
        additions.push(`${JSON.stringify(key)}: ${JSON.stringify(value)}`)
        continue
      }
      const previous = JSON.parse(text.slice(node.start, node.end))
      if (JSON.stringify(previous) === JSON.stringify(value)) continue
      if (node.members && value !== null && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(previous).every(name => Object.hasOwn(value, name))) {
        patchObject(node, value as Record<string, unknown>)
      } else {
        edits.push({ start: node.start, end: node.end, replacement: JSON.stringify(value) })
      }
    }
    if (additions.length) edits.push({ start: object.end - 1, end: object.end - 1, replacement: `${object.members?.size ? ',' : ''} ${additions.join(', ')}` })
  }
  patchObject(step, changes)
  for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end)
  return text
}
