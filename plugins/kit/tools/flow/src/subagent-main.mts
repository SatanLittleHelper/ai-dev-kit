import type { SupportedCapability } from './agent-capabilities.mts'
import { RESULT_FORMAT } from './subagent-protocol.mts'
import type { TaskInput } from './subagent-task.mts'

// Кому уходят замечания: тому же субагенту, если есть способ продолжить диалог, иначе новому по запасному сценарию.
const sameSubagent = (cap: SupportedCapability): string => (cap.continueTool ? 'тому же субагенту' : 'новому субагенту по запасному сценарию ниже')

const start = (cap: SupportedCapability): string => `Не выполняйте стадию сами: запустите субагента (инструмент ${cap.launchTool}) и передайте ему текст subagentTask как есть, без правок и пересказа. Модель не указывайте.${cap.continueTool ? ' Сохраните идентификатор субагента из ответа запуска.' : ''}`

const commonResults = (cap: SupportedCapability): string[] => [
  cap.continueTool
    ? `RESULT: needs-input — задайте пользователю вопрос дословно, с вариантами, и передайте его ответ тому же субагенту через ${cap.continueTool} по сохранённому идентификатору.`
    : 'RESULT: needs-input — задайте пользователю вопрос дословно, с вариантами, и передайте его ответ новому субагенту по запасному сценарию ниже: продолжения диалога у этого агента нет.',
  'RESULT: skip-proposal — проверьте, что правила стадии из пакета допускают пропуск с названной причиной. Если допускают пропуск, выполните flow skip <стадия> --reason "<причина>". Если не допускают, не выполняйте flow skip, сообщите пользователю причину и ждите его решения.',
  'RESULT: blocked или ответ без RESULT — сообщите причину пользователю, не обходите её; решение за пользователем.',
]

const documentReplies = (cap: SupportedCapability): string[] => [
  'После каждого flow submit и flow wait разбирайте фактический ответ заново, не предполагая следующего:',
  'approved — стадия закрыта, переходите к следующей; после approved от flow submit flow wait не выполняйте.',
  'pending — выполните flow wait одним фоновым вызовом. Если ответ flow wait — pending с признаком простоя (stall), не повторяйте ожидание сами: сообщите пользователю о простое и спросите, ждать или прервать, как велит skill task-flow.',
  'review-handoff — ревью документа делает основной агент субагентом только для чтения; сам документ не правьте.',
  `review-feedback в обычной итерации — передайте замечания ${sameSubagent(cap)}; после его RESULT: done выполните review record-iteration с решениями по замечаниям и снова flow submit.`,
  'review-feedback при исчерпанном лимите кругов — выполните то, что требует instruction ответа (замечания и позиции сторон, flow submit без record-iteration); субагента подключайте только для правок документа.',
  `annotated — передайте замечания человека ${sameSubagent(cap)}; после его RESULT: done выполните flow validate и flow submit и разберите ответ flow submit по этой таблице.`,
  'dismissed — стадия остаётся открытой: дальше не продолжайте и сообщите пользователю.',
  'blocked — прочитайте reason и устраните причину, не обходя её.',
  cap.continueTool
    ? `Субагент во время submit и wait не работает: он завершил ход после RESULT: done и просыпается только по ${cap.continueTool}. flow wait выполняйте только после pending.`
    : 'Субагент во время submit и wait не работает: он завершил работу после RESULT: done. flow wait выполняйте только после pending.',
]

const lost = (cap: SupportedCapability): string => cap.continueTool
  ? `Если идентификатора субагента нет (контекст основного чата сжат, субагент недоступен, ${cap.continueTool} вернул ошибку), запустите нового субагента с тем же subagentTask и допишите в его конец:`
  : 'Продолжения диалога у агента нет, поэтому на каждый вопрос пользователя и каждое замечание запускайте нового субагента с тем же subagentTask и допишите в его конец:'

const DECISIONS = 'Повтор после blocked, смена профиля сайдкара и смена метода — решения пользователя: передайте их текстом в дополнении. Смену метода выполните командой flow next --method <метод>; сделанное остаётся в рабочем дереве, а задание строится по новому методу.'

function recoveryInstructions(input: TaskInput): string[] {
  const loss = lost(input.capability)
  if (input.resultKind === 'draft') {
    return [`${loss} путь текущего черновика ${input.resultPath} (в нём вся накопленная работа: продолжайте правку этого файла) и текст ответа пользователя или замечаний.`, DECISIONS]
  }

  const plan = input.sources.find(source => source.label === 'план')?.path ?? '<путь плана>'
  const sidecar = input.method === 'sidecar-implement'
    ? [`Для sidecar-implement новый субагент начинает с sidecar implement status ${plan} и действует по состоянию (skill kit:sidecar-implement): нет state.json — start; незавершённый handoff (handoff=true) — выполнить запросы и resume --result-file=<файл результатов>, файл обязателен; обычный таймаут без handoff — resume без --result-file, файл запрещён; уже записанные файлы результатов повторно не выполнять.`]
    : []

  return [`${loss} указание изучить git status и git diff рабочего дерева как уже сделанную работу и продолжить с неё, путь файла-доказательства ${input.resultPath} и текст ответа пользователя. Коммитов нет: сделанное лежит в рабочем дереве.`, ...sidecar, DECISIONS]
}

// Отказ инструмента во время работы: статическая таблица не знает, есть ли инструмент в этой сессии.
function failureRules(input: TaskInput): string[] {
  const { capability, agent, resultPath } = input

  return [
    `Отказ инструмента запуска (инструмента ${capability.launchTool} нет в сессии или первый запуск завершился ошибкой): сообщите пользователю причину и выполните flow next --agent ${agent} --no-subagents; затем проведите стадию сами по прежнему пакету.`,
    `Отказ повторного запуска после начала работы субагента (в ${resultPath} или в рабочем дереве уже есть его изменения): не затирайте черновик и рабочее дерево, сообщите пользователю причину и спросите пользователя, продолжать ли стадию вручную с этого места.`,
    ...(capability.continueTool ? ['Ошибка продолжения диалога — не отказ запуска: запустите нового субагента запасным сценарием выше, без вопроса пользователю.'] : []),
  ]
}

export function mainAgentInstructions(input: TaskInput): string[] {
  const document = input.resultKind === 'draft'
  const done = document
    ? 'RESULT: done — выполните flow submit и разбирайте фактический ответ по таблице ниже.'
    : `RESULT: done — выполните flow done implement --evidence ${input.resultPath}.`

  return [start(input.capability), ...RESULT_FORMAT, 'Действия по результату субагента:', done, ...commonResults(input.capability), ...(document ? documentReplies(input.capability) : []), ...recoveryInstructions(input), ...failureRules(input)]
}
