import type { BugDecision } from './decision.mts'
import { IMPLEMENT_METHODS } from './stages.mts'
import type { AgentStageName, ImplementMethod } from './stages.mts'
import type { AgentPackage, NeedsInputResponse } from './types.mts'
import { legacyCheckLine, legacyImplementLine, legacySimplifyLine } from './legacy.mts'

export const evidenceFile = (id: string, stage: AgentStageName): string => `tmp/flow/${id}/${stage}.md`

export const isImplementMethod = (value: string): value is ImplementMethod => (IMPLEMENT_METHODS as readonly string[]).includes(value)

export function methodQuestion(): NeedsInputResponse {
  return {
    result: 'needs-input',
    question: 'План согласован. Начинаем реализацию? Каким методом её вести? После ответа выполните: flow next --method <метод>.',
    options: [...IMPLEMENT_METHODS],
  }
}

function methodHint(method: ImplementMethod, planPath?: string, diagnosisPath?: string, quick = false): string {
  const missing = diagnosisPath ? `плана нет, работайте по диагнозу: ${diagnosisPath}` : quick ? 'плана нет, работайте по описанию задачи от пользователя' : 'путь плана неизвестен (стадия plan пропущена): уточните его у пользователя'
  const plan = planPath ? `план: ${planPath}` : missing
  if (method === 'inline') return `${quick ? 'выполняйте работу' : 'выполняйте задачи плана'} сами, по порядку, по TDD (${plan})`
  if (method === 'subagent-driven-development') return `вызовите skill superpowers:subagent-driven-development и следуйте rules/skills/subagent-driven-development.md (${plan})`
  return `вызовите skill kit:sidecar-implement (${plan})`
}

function bugLines(decision: BugDecision | undefined, diagnosisPath: string | undefined): string[] {
  if (!diagnosisPath) return []
  const test = decision === 'test-only'
    ? 'Баг уже исправлен: напишите регрессионный тест, временно сломайте код и убедитесь, что тест падает с тем же симптомом, затем верните код.'
    : 'Сначала напишите падающий регрессионный тест с симптомом из тикета, затем исправление, после него тест должен пройти.'
  return [test, `Диагноз: ${diagnosisPath}. Если сценарий уже покрыт тестом, новый не пишите, сошлитесь на существующий.`]
}

const NATIVE_SIMPLIFY_AGENTS = ['claude']

export function agentPackage(id: string, stage: AgentStageName | 'review' | 'pr', options: { disagreements?: string[]; method?: ImplementMethod; agent?: string; planPath?: string; stepDir?: string; quick?: boolean; closeCommand?: string; decision?: BugDecision; diagnosisPath?: string; parallel?: boolean } = {}): AgentPackage {
  if (stage === 'review') {
    return { stage, instructions: [
      'Ревью кода запускает код: выполните flow submit, затем flow wait.',
      'Ответ annotated содержит замечания: исправьте их и снова выполните flow submit. Ответ approved закрывает стадию сам.',
      ...(options.disagreements ?? []),
    ] }
  }
  if (stage === 'pr') {
    const closing = options.closeCommand
      ? `до создания PR закройте его командой \`${options.closeCommand}\`.`
      : 'закройте шаг роадмапа вручную по правилам skill roadmap до создания PR.'
    const closeStep = options.stepDir
      ? [`Шаг роадмапа (папка ${options.stepDir}): ${closing} flow done pr откажет, пока шаг не closed.`]
      : []
    return { stage, instructions: [
      ...closeStep,
      'Если стадия review получила approved, создайте PR без отдельной просьбы: согласование включает необходимые коммит и push. Если review пропущена или не согласована, для коммита и push нужна явная просьба пользователя.',
      'Создайте PR по правилам PR-flow (в Codex — навык pr-flow из kit, в Claude Code — инструкции мода из kit, в OpenCode — инструкции pr-flow-opencode) и убедитесь, что он открыт из текущей ветки.',
      'Закройте стадию: flow done pr --evidence <URL PR>. Для задачи Jira после проверки PR тикет переводится в «Ревью».',
    ] }
  }

  const path = evidenceFile(id, stage)
  const close = `Сохраните итог в файл ${path} и закройте стадию: flow done ${stage} --evidence ${path}.`
  if (stage === 'implement') {
    const method = options.method!
    const lead = options.quick ? 'Реализуйте задачу' : options.diagnosisPath && !options.planPath ? 'Реализуйте исправление' : 'Реализуйте согласованный план'
    return { stage, evidencePath: path, method, instructions: [
      `${lead} методом «${method}»: ${methodHint(method, options.planPath, options.diagnosisPath, options.quick)}.`,
      ...(options.quick ? [`Лёгкий маршрут: до правок запишите в файл ${path} 2–3 строки (что меняете и как проверите). Это рекомендация, код её не проверяет. Если задача оказалась не простой, остановитесь, сообщите пользователю и по его решению выполните flow upgrade --reason "<причина>".`] : []),
      ...bugLines(options.decision, options.diagnosisPath),
      legacyImplementLine(id),
      'Ревью кода на этой стадии не делается и полные прогоны не запускаются: red/green по одному файлу идут внутри задач, полный набор тестов и сборки проверяют pre-push проекта и CI на этапе PR.',
      `Запишите в файл ${path} выполненные команды и их итог, затем: flow done implement --evidence ${path}.`,
      ...(options.parallel ? ['Маршрут parallel: после flow done зафиксируйте результат ветки командой flow parallel result implement --id <идентификатор>.'] : []),
    ] }
  }
  if (stage === 'tests') {
    return { stage, evidencePath: path, instructions: [
      'Напишите интеграционные и e2e-тесты, требуемые тест-планом, по спеке и согласованному тест-плану: поведение по спеке, а не по деталям реализации. Для каждого карточного ID — один тест нужного уровня; недостающую инфраструктуру не заменяйте более слабым уровнем. Скриншотные кейсы пишет ветка implement по плану реализации. Если интеграционных и e2e-кейсов в тест-плане нет, стадию всё равно закройте командой flow done tests с файлом-итогом, где это сказано: пропускать её нельзя.',
      `${close} Затем зафиксируйте результат ветки: flow parallel result tests --id <идентификатор>.`,
    ] }
  }
  if (stage === 'merge') {
    return { stage, evidencePath: path, instructions: [
      'Выполните общий прогон всех новых тестов: flow parallel run begin --id <идентификатор>, затем для каждого вида, требуемого тест-планом (список в поле requiredKinds ответа flow parallel status), flow parallel run entry --kind <вид> --command "<объявленная команда>", затем flow parallel run finish. Неуспех — причину исправляет соответствующая ветка, затем прогон повторяется целиком.',
      `${close} Закрытие возможно только после успешного общего прогона.`,
    ] }
  }
  if (stage === 'simplify') {
    const native = NATIVE_SIMPLIFY_AGENTS.includes(options.agent ?? 'claude')
    return { stage, evidencePath: path, instructions: [
      native ? 'Выполните нативный /simplify по изменениям задачи.' : 'Вызовите skill kit:simplify: в этом агенте нативного /simplify нет.',
      legacySimplifyLine(id),
      close,
    ] }
  }
  if (stage === 'check') {
    return { stage, evidencePath: path, instructions: [
      'Проведите ревью кода по skill superpowers:requesting-code-review. Найденное исправляйте молча, без отчёта пользователю, кроме спорного пути совместимости (порядок — в строке про существенное замечание).',
      legacyCheckLine(id),
      close,
    ] }
  }

  return { stage, evidencePath: path, instructions: [
    'Проведите ручное тестирование изменений по skill kit:testing-changes. Отчёт на согласование показывается, только если есть провалы, замечания или пропуски; при чистом прохождении сразу закрывайте стадию.',
    `Документы прогона testing-changes удаляются, поэтому перенесите итог в файл ${path} и закройте стадию: flow done local-test --evidence ${path}.`,
  ] }
}
