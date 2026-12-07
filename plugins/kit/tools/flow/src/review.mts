import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileHash } from './evidence.mts'
import { testPlanMode } from './next.mts'
import { loadRules } from './rules.mts'
import { detectStacks } from './stack.mts'
import { recordIterationCommand, ReviewUnavailable } from './runners.mts'
import type { Runners } from './runners.mts'
import { writeState } from './store.mts'
import { blocked } from './responses.mts'
import type { BlockedResponse, PendingResponse, ReviewFeedbackResponse, ReviewHandoffResponse, ReviewProgress, ReviewSummary, TaskState } from './types.mts'

export function reviewFocus(root: string, state: TaskState, stage: 'test-plan' | 'plan'): string {
  const testPlan = testPlanMode(state)
  const spec = state.stages.find(candidate => candidate.name === 'spec')
  const specLine = spec?.status === 'done' && spec.evidence
    ? `Согласованная спека: ${spec.evidence}.`
    : spec?.status === 'skipped' && spec.evidence ? `Согласованная спека (согласована ранее): ${spec.evidence}.` : 'Спеки нет (стадия пропущена).'
  const combined = stage === 'plan' && testPlan.mode === 'combined'
  const combinedLine = combined
    ? ' Секция «## Тест-кейсы» — совмещённый тест-план: проверьте покрытие требований спеки, слои, ветви, тавтологичность кейсов, поведение вместо реализации и антипаттерны тестирования (правила — writing-test-plans.md).'
    : ''
  const approved = stage === 'plan' && testPlan.mode === 'separate' ? ` Согласованный тест-план: ${testPlan.path}; каждый его ID должен встретиться ровно в одной задаче, новых тестов в плане быть не должно.` : ''
  const found = loadRules(root, stage, detectStacks(root))
  if ('reason' in found) throw new ReviewUnavailable(found.reason)
  const paths = found.rules.map(rule => join(found.dir, rule.name))
  if (stage === 'plan') {
    for (const rule of ['base/testing.md', 'base/test-execution-policy.md']) {
      const path = join(found.dir, rule)
      if (!existsSync(path)) throw new ReviewUnavailable(`Не найден файл правил ${path}.`)
      paths.push(path)
    }
    if (combined) {
      const combinedRules = join(found.dir, 'skills/writing-test-plans.md')
      if (!existsSync(combinedRules)) throw new ReviewUnavailable(`Не найден файл правил ${combinedRules}.`)
      paths.push(combinedRules)
    }
  }
  const rules = ` Прочитайте правила: ${paths.join(', ')}.`

  return `${specLine}${approved}${combinedLine}${rules} Отметьте лишние задачи и спекулятивные опции, зависимости, слои.`
}

const REVIEW_MAX = 3
const DISAGREEMENT = /^(?:# [^\r\n]+\r?\n\s*)?##[ \t]+Не сошлись[ \t]*(?:\r?\n|$)/
const PLAN_DISAGREEMENT = /^([ \t\r\n]*<!-- plan-review:implementation -->\r?\n)##[ \t]+Не сошлись[ \t]*\r?\n[\s\S]*?^<!-- plan-review-disagreement:end -->\r?\n/m

const disagreementInstruction = (stage: 'test-plan' | 'plan') => stage === 'plan'
  ? 'Добавьте в начало черновика раздел «Не сошлись». В размеченном плане вставьте его сразу после первого маркера implementation и закончите строкой <!-- plan-review-disagreement:end -->. Остальной текст оставьте прежним.'
  : 'Добавьте в начало черновика раздел «Не сошлись».'

export function reviewDraft(root: string, state: TaskState, stage: 'test-plan' | 'plan', draft: string, runners: Runners['review']):
  { summary?: ReviewSummary } | { response: BlockedResponse | PendingResponse | ReviewFeedbackResponse | ReviewHandoffResponse } {
  const hash = fileHash(root, draft)
  const saved = state.reviews?.[stage]
  const staleDone = stage === 'plan' && saved?.status === 'done' && saved.draftHash !== hash
  const progress = saved?.draft === draft && !staleDone ? saved : undefined
  if (saved?.status === 'waiting' && (saved.draft !== draft || saved.draftHash !== hash)) {
    return { response: blocked('Черновик изменился во время ревью. Дождитесь завершения текущей итерации.') }
  }
  if (progress?.status === 'done') return {}
  if (progress?.status === 'exhausted') {
    const markdown = readFileSync(draft, 'utf8')
    if (stage === 'plan' && markdown.trimStart().startsWith('<!-- plan-review:implementation -->')) {
      const note = PLAN_DISAGREEMENT.exec(markdown)
      if (note?.index === 0) {
        const reviewed = note[1] + markdown.slice(note[0].length)
        if (createHash('sha256').update(reviewed).digest('hex') === progress.draftHash) return {}
        delete state.reviews?.[stage]
        writeState(root, state)
        return { response: blocked('План изменён после последнего ревью. Уберите раздел «Не сошлись» и повторите flow submit для новой версии.') }
      }
    } else if (DISAGREEMENT.test(markdown.trimStart())) {
      return {}
    }
    return { response: blocked(`Ревью исчерпало три итерации. ${disagreementInstruction(stage)} Повторите flow submit.`) }
  }

  try {
    const save = (next: ReviewProgress): void => {
      state.reviews = { ...state.reviews, [stage]: next }
      writeState(root, state)
    }
    let summary: ReviewSummary
    let reason: 'converged' | 'cap-hit' | undefined

    if (progress?.status === 'finishing') {
      ({ summary, reason } = progress)
    } else {
      const pending = (): { response: PendingResponse } => ({ response: {
        result: 'pending', backgroundReview: true, task: state.id, stage, draft, instruction: 'Автоматическое ревью выполняется. Выполните flow wait.',
      } })
      const focus = reviewFocus(root, state, stage)
      if (progress === undefined) runners.reset({ draft, cwd: root })
      const options = { draft, type: stage, max: REVIEW_MAX, focus, cwd: root, agent: state.agent }
      let result
      if (progress?.status === 'waiting' && runners.wait) {
        result = runners.wait({ draft, cwd: root, id: progress.jobId, timeoutMs: 0 })
      } else if (runners.start && runners.wait) {
        const started = runners.start(options)
        if (typeof started === 'string') {
          save({ status: 'waiting', draft, draftHash: hash, jobId: started })
          return pending()
        }
        result = started
      } else {
        result = runners.run(options)
      }
      if (!result) return pending()
      if ('handoff' in result) {
        // Статус running сохраняет петлю: следующий submit не сбросит её и разберёт отчёт.
        save({ status: 'running', draft, draftHash: hash })
        const { agent, iter, promptPath, reportPath } = result
        return { response: {
          result: 'review-handoff', agent, task: state.id, stage, iter, promptPath, reportPath,
          instruction: 'Запустите субагента только на чтение с промптом из promptPath, дождитесь ответа, сохраните его дословно в reportPath и повторите flow submit с теми же аргументами. flow wait здесь не нужен. Пути — от корня репозитория. Не ревьюйте документ сами; если субагентов нет, остановитесь и сообщите, что ревью недоступно.',
        } }
      }
      const { atCap, ...outcome } = result
      summary = outcome
      reason = summary.converged ? 'converged' : atCap || summary.iter >= REVIEW_MAX ? 'cap-hit' : undefined
      if (reason) save({ draft, draftHash: hash, status: 'finishing', summary, reason })
    }

    if (reason) runners.finish({ draft, cwd: root, reason })
    const reviewedHash = progress?.status === 'finishing' ? progress.draftHash : hash
    save({ draft, draftHash: reviewedHash, status: reason === 'converged' ? 'done' : reason === 'cap-hit' ? 'exhausted' : 'running' })
    if (stage === 'plan' && reviewedHash !== hash) {
      return { response: blocked('Предыдущее ревью завершено для другой версии плана. Повторите flow submit.') }
    }
    if (summary.converged) return { summary }

    const { iter, max, verdict, blocking, reportPath } = summary
    const instruction = reason === 'cap-hit'
      ? `Предел итераций исчерпан. ${disagreementInstruction(stage)} Укажите замечания и позиции сторон и повторите flow submit.`
      : `Исправьте замечания или объясните, почему их отклонили. Запишите решение командой ${recordIterationCommand(root, draft)} и повторите flow submit.`

    return { response: { result: 'review-feedback', task: state.id, stage, iter, max, verdict, blocking, reportPath, instruction } }
  } catch (error) {
    if (error instanceof ReviewUnavailable) {
      if (progress?.status === 'waiting' && progress.draftHash === hash) {
        state.reviews = { ...state.reviews, [stage]: { status: 'running', draft, draftHash: hash } }
        writeState(root, state)
      }
      return { response: blocked(`Ревью через сайдкар недоступно: ${error.message}`) }
    }
    throw error
  }
}
