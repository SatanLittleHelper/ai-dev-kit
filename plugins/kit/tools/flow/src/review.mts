import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileHash } from './evidence.mts'
import type { ReviewedStage } from './document-policy.mts'
import { testPlanMode } from './next.mts'
import { IMPLEMENTATION_LABEL, readReviewedPlanSnapshot, reviewedPlanSnapshotPath, sameReviewedContent, selectPlanBlocks, writeReviewedPlanSnapshot } from './plan-review.mts'
import { loadRules } from './rules.mts'
import { legacyCriterion } from './legacy.mts'
import { detectStacks } from './stack.mts'
import { recordIterationCommand, ReviewUnavailable } from './runners.mts'
import type { Runners } from './runners.mts'
import { writeState } from './store.mts'
import { blocked } from './responses.mts'
import type { BlockedResponse, PendingResponse, ReviewFeedbackResponse, ReviewHandoffResponse, ReviewProgress, ReviewSummary, TaskState } from './types.mts'

export function reviewFocus(root: string, state: TaskState, stage: ReviewedStage): string {
  const found = loadRules(root, stage, detectStacks(root))
  if ('reason' in found) throw new ReviewUnavailable(found.reason)
  const paths = found.rules.map(rule => join(found.dir, rule.name))

  // Спеку ревьюит сайдкар до показа: фокус на границах, проверяемости и непротиворечивости требований, а не на более ранних документах.
  if (stage === 'spec') {
    const rules = ` Прочитайте правила: ${paths.join(', ')}.`
    return `Проверьте спеку как основу тест-плана и плана: границы решения, проверяемость требований (каждое — с критерием успеха), непротиворечивость требований между собой.${rules} Отметьте недоопределённость, смешение уровней абстракции и спекулятивные опции без обоснования. Существенное замечание: ${legacyCriterion(state.id)}.`
  }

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

  return `${specLine}${approved}${combinedLine}${rules} Отметьте лишние задачи и спекулятивные опции, зависимости, слои. Существенное замечание: ${legacyCriterion(state.id)}.`
}

// Сколько раз документ передаётся между агентом и ревьюером: с человеком в цикле — 3, без человека (skipPlannotator) — 5.
// После исчерпания лимит окончательный: новый цикл начинает только flow restart с причиной.
const REVIEW_MAX_WITH_HUMAN = 3
const REVIEW_MAX_WITHOUT_HUMAN = 5
export const reviewMax = (withoutHuman: boolean): number => withoutHuman ? REVIEW_MAX_WITHOUT_HUMAN : REVIEW_MAX_WITH_HUMAN
const UNMARKED_DISAGREEMENT = /^<!-- plan-review:disagreement -->\r?\n##[ \t]+Не сошлись[ \t]*\r?\n[\s\S]*?^<!-- plan-review-disagreement:end -->\r?\n/m
const PLAN_DISAGREEMENT = /^([ \t\r\n]*<!-- plan-review:implementation -->\r?\n)##[ \t]+Не сошлись[ \t]*\r?\n[\s\S]*?^<!-- plan-review-disagreement:end -->\r?\n/m

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

export function reviewedTextWithoutDisagreement(markdown: string): string | undefined {
  const marked = markdown.trimStart().startsWith('<!-- plan-review:implementation -->')
  const match = (marked ? PLAN_DISAGREEMENT : UNMARKED_DISAGREEMENT).exec(markdown)
  if (match?.index === 0) return marked ? match[1] + markdown.slice(match[0].length) : markdown.slice(match[0].length)
  if (markdown.includes('<!-- plan-review:disagreement -->') || markdown.includes('<!-- plan-review-disagreement:end -->')) return undefined
  return markdown
}

// После исчерпания ревью плана допускается исправление только маркеров выбора частей: содержание обязано совпасть с проверенным снимком.
function technicalMarkupFix(root: string, id: string, stage: ReviewedStage, draftHash: string, markdown: string):
  { technicalMarkup: true } | { response: BlockedResponse } | undefined {
  if (stage !== 'plan') return undefined
  const snapshot = readReviewedPlanSnapshot(root, id, draftHash)
  if (snapshot === undefined || markdown === snapshot || !sameReviewedContent(snapshot, markdown)) return undefined
  try {
    selectPlanBlocks(markdown, [IMPLEMENTATION_LABEL])
  } catch (error) {
    return { response: blocked(`План не прошёл проверку разметки: ${(error as Error).message}`) }
  }
  return { technicalMarkup: true }
}

const RESTART_HINT = 'Текст после последнего ревью менять нельзя. Если документ нужно переписать, выполните flow restart <стадия> --reason "<причина>": только так начинается новый цикл ревью.'

function disagreementInstruction(stage: ReviewedStage, withoutHuman: boolean): string {
  const closing = withoutHuman
    ? ' Стадия закроется без показа; замечания, с которыми не сошлись, агент сообщит пользователю на ближайшем шаге с его участием.'
    : ''
  if (stage === 'plan') {
    return `Добавьте в начало черновика раздел «Не сошлись». В размеченном плане вставьте его сразу после первого маркера implementation и закончите строкой <!-- plan-review-disagreement:end -->. Остальной текст оставьте прежним.${closing} ${RESTART_HINT}`
  }
  return `Добавьте в начало черновика раздел «Не сошлись», ограничив его строками <!-- plan-review:disagreement --> и <!-- plan-review-disagreement:end -->. Остальной текст оставьте прежним.${closing} ${RESTART_HINT}`
}

// Текст раздела «Не сошлись» из начала черновика (без маркеров и заголовка) или undefined, если раздела нет.
export function disagreementNote(markdown: string, stage: ReviewedStage): string | undefined {
  const marked = stage === 'plan' && markdown.trimStart().startsWith('<!-- plan-review:implementation -->')
  const match = (marked ? PLAN_DISAGREEMENT : UNMARKED_DISAGREEMENT).exec(markdown)
  if (match?.index !== 0) return undefined
  const section = match[0].replace(/^[\s\S]*?##[ \t]+Не сошлись[ \t]*\r?\n/, '').replace(/<!-- plan-review-disagreement:end -->\r?\n$/, '')
  return section.trim()
}

export function reviewDraft(root: string, state: TaskState, stage: ReviewedStage, draft: string, runners: Runners['review'], withoutHuman = false):
  { summary?: ReviewSummary; technicalMarkup?: true } | { response: BlockedResponse | PendingResponse | ReviewFeedbackResponse | ReviewHandoffResponse } {
  const hash = fileHash(root, draft)
  const saved = state.reviews?.[stage]
  const staleDone = saved?.status === 'done' && saved.draftHash !== hash
  let progress: ReviewProgress | undefined = saved?.draft === draft && !staleDone ? saved : undefined
  if (saved?.status === 'waiting' && (saved.draft !== draft || saved.draftHash !== hash)) {
    return { response: blocked('Черновик изменился во время ревью. Дождитесь завершения текущей итерации.') }
  }
  if (progress?.status === 'done') return {}
  if (progress?.status === 'exhausted') {
    const exhaustedResponse = (): { response: BlockedResponse } =>
      ({ response: blocked(`Ревью исчерпало лимит итераций (${reviewMax(withoutHuman)}). ${disagreementInstruction(stage, withoutHuman)} Повторите flow submit.`) })
    const markdown = readFileSync(draft, 'utf8')
    // Размеченный план: блок «Не сошлись» идёт сразу после первого маркера implementation; остальной Markdown: между двумя комментариями.
    const markedPlan = stage === 'plan' && markdown.trimStart().startsWith('<!-- plan-review:implementation -->')
    const note = (markedPlan ? PLAN_DISAGREEMENT : UNMARKED_DISAGREEMENT).exec(markdown)
    if (note?.index === 0) {
      const reviewed = markedPlan ? note[1] + markdown.slice(note[0].length) : markdown.slice(note[0].length)
      if (sha256(reviewed) === progress.draftHash) return {}
      // Исчерпание окончательно: запись ревью сохраняется, начать заново можно только через flow restart.
      const technical = technicalMarkupFix(root, state.id, stage, progress.draftHash, markdown)
      if (technical) return technical
      return { response: blocked(`${stage === 'plan' ? 'План' : 'Документ'} изменён после последнего ревью: раздел «Не сошлись» принимается только к проверенному тексту. ${RESTART_HINT}`) }
    }
    const technical = technicalMarkupFix(root, state.id, stage, progress.draftHash, markdown)
    return technical ?? exhaustedResponse()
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
      const options = { draft, type: stage === 'spec' ? 'design' as const : stage, max: reviewMax(withoutHuman), focus, cwd: root, agent: state.agent }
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
      if (!result || 'pending' in result) return pending()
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
      reason = summary.converged ? 'converged' : atCap || summary.iter >= reviewMax(withoutHuman) ? 'cap-hit' : undefined
      if (reason) save({ draft, draftHash: hash, status: 'finishing', summary, reason })
    }

    if (reason) runners.finish({ draft, cwd: root, reason })
    const reviewedHash = progress?.status === 'finishing' ? progress.draftHash : hash
    // Проверенный план сохраняется как снимок: после исчерпания только он позволяет отличить правку маркеров от правки содержания.
    if (reason === 'cap-hit' && stage === 'plan' && reviewedHash === hash) {
      writeReviewedPlanSnapshot(reviewedPlanSnapshotPath(root, state.id, hash), readFileSync(draft, 'utf8'))
    }
    save({ draft, draftHash: reviewedHash, status: reason === 'converged' ? 'done' : reason === 'cap-hit' ? 'exhausted' : 'running' })
    if (reviewedHash !== hash) {
      return { response: blocked('Предыдущее ревью завершено для другой версии документа. Повторите flow submit.') }
    }
    if (summary.converged) return { summary }

    const { iter, max, verdict, blocking, reportPath } = summary
    const instruction = reason === 'cap-hit'
      ? `Предел итераций исчерпан. ${disagreementInstruction(stage, withoutHuman)} Укажите замечания и позиции сторон и повторите flow submit.`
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
