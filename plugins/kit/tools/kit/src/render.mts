import type { Report } from './types.mts'

export function renderJson(report: Report): string {
  // публичные поля в контрактном порядке (U56): лишние ключи не выводятся
  const findings = report.findings.map(f => {
    const o: Record<string, unknown> = { check: f.check }
    if (f.channel !== undefined) o.channel = f.channel
    o.message = f.message
    if (f.expected !== undefined) o.expected = f.expected
    if (f.actual !== undefined) o.actual = f.actual
    return o
  })
  return `${JSON.stringify({ ok: report.ok, code: report.code, findings }, null, 2)}\n`
}

export function renderText(report: Report): string {
  if (report.code === 0) return 'паритет: расхождений нет\n'
  let out = ''
  for (const f of report.findings) {
    let line = `${f.check}: ${f.message}` // любая находка, включая секции с кодом 2 (M3)
    const parts: string[] = []
    if (f.expected !== undefined) parts.push(`ожидалось: ${f.expected}`)
    if (f.actual !== undefined) parts.push(`получено: ${f.actual}`)
    if (parts.length) line += ` (${parts.join('; ')})`
    out += `${line}\n`
  }
  return out
}
