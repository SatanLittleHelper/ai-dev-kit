import type { Runner } from '../update.mts'
import type { Agent } from '../types.mts'
import type { Step } from './plan.mts' // Step определён в plan.mts (Task 3) — здесь НЕ переобъявляется

// `stdout`/`stderr` — аддитивные наблюдения (stderr СЫРОЙ: интерливинг `execute` использовал r.stderr.trim(),
// warnOf свернул бы внутренние пустые строки) — агрегируются только в update-отчёте; для агрегации в отчёте `kit update` (C5): интерливинг байт-в-байт
// воспроизводит прежний `execute` (stdout каждой команды + stderr упавших). `kit install` их НЕ сериализует
// (прореживание в install.mts) — контракт install JSON не пополняется.
export type ExecResult = { command: string; channel?: Agent; status: 'ok' | 'failed' | 'skipped' | 'warned'; reason?: string; warnings?: string[]; stderr?: string; stdout?: string }
const warnOf = (stderr: string): string[] => stderr.split('\n').filter(l => l.trim())

export function runSteps(steps: Step[], root: string, runner: Runner): ExecResult[] {
  const out: ExecResult[] = []
  for (const s of steps) {
    const command = s.argv.join(' ')
    if (s.guard) { const g = runner.run(s.guard.argv[0], s.guard.argv.slice(1), root, { readOnly: true }); if (g.code === 0 && g.stdout.includes(s.guard.match)) { out.push({ command, status: 'skipped' }); continue } }
    const r = runner.run(s.argv[0], s.argv.slice(1), root)
    if (r.code === 0) { out.push({ command, status: 'ok', warnings: warnOf(r.stderr), stdout: r.stdout }); continue }
    if (s.onFail && 'retry' in s.onFail) {
      // Как `upgrade && add` в прежней обёртке: цепочка короткозамкивается на первом неуспехе, ok = успех последней команды
      let ok = true
      for (const argv of s.onFail.retry) { if (!(ok = runner.run(argv[0], argv.slice(1), root).code === 0)) break }
      out.push(ok
        ? { command, status: 'ok', warnings: warnOf(r.stderr), stdout: r.stdout }
        : { command, status: 'failed', reason: `код ${r.code}`, stdout: r.stdout, stderr: r.stderr })
    } else if (s.onFail) out.push({ command, status: 'warned', warnings: warnOf(r.stderr), stdout: r.stdout, stderr: r.stderr }) // `|| true` / «could not add» — не фатально
    else out.push({ command, status: 'failed', reason: `код ${r.code}`, stdout: r.stdout, stderr: r.stderr })
  }
  return out
}
