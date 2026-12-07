// Ревью субагентом хоста: тул не может запустить его сам, поэтому выдаёт задание и принимает отчёт.
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileSha256 } from '../common.mts'
import { SUBAGENT } from '../profiles.mts'
import { buildSubagentPrompt } from './prompts.mts'

export interface HandoffInput {
  doc: { abs: string; rel: string; cwd: string }
  dir: string
  state: any
  iter: number
  maxRetries: number
  hasVerdict: (text: string) => boolean
}

export type HandoffStep =
  | { done: true; reportPath: string; retries: number }
  | { done: false; task: Record<string, unknown> }

const NO_VERDICT_NOTE = `\n\nAn earlier reply to this task came back without a VERDICT line. Reply with the complete review, not an announcement of what you are going to do.`

export function handoffIteration({ doc, dir, state, iter, maxRetries, hasVerdict }: HandoffInput): HandoffStep {
  const previous = iter > 1 ? relative(doc.cwd, join(dir, `iter-${iter - 1}-report.md`)) : null
  const previousDoc = iter > 1 ? relative(doc.cwd, join(dir, `iter-${iter - 1}-doc.md`)) : null
  const prompt = buildSubagentPrompt(doc.rel, state.focus, state.doc_type, state.iter_notes ?? [], previous, previousDoc)
  // Задание — это версия документа вместе с промптом: смена --type или --focus тоже отменяет выдачу.
  const key = createHash('sha256').update(fileSha256(doc.abs)).update(prompt).digest('hex')
  // Путь отчёта свой у каждой выдачи: опоздавший ответ прошлого субагента не будет принят.
  const issue = (retries: number) => ({ iter, key, retries, report: `iter-${iter}-report-${randomUUID().slice(0, 8)}.md` })
  let pending = state.handoff?.iter === iter && state.handoff.key === key ? state.handoff : null

  if (pending && existsSync(join(dir, pending.report))) {
    const received = join(dir, pending.report)
    if (hasVerdict(readFileSync(received, 'utf8')) || pending.retries >= maxRetries) {
      const reportPath = join(dir, `iter-${iter}-report.md`)
      // Копия, а state.handoff чистит петля вместе с вердиктом: после сбоя тот же отчёт примется снова.
      copyFileSync(received, reportPath)
      copyFileSync(doc.abs, join(dir, `iter-${iter}-doc.md`))
      return { done: true, reportPath, retries: pending.retries }
    }
    pending = issue(pending.retries + 1)
  }

  pending ??= issue(0)
  state.handoff = pending
  const promptPath = join(dir, `iter-${iter}-prompt.md`)
  writeFileSync(promptPath, pending.retries ? prompt + NO_VERDICT_NOTE : prompt)

  return { done: false, task: {
    handoff: true, agent: SUBAGENT, iter, max: state.max,
    prompt_path: relative(doc.cwd, promptPath),
    report_path: relative(doc.cwd, join(dir, pending.report)),
    state_dir: relative(doc.cwd, dir),
  } }
}
