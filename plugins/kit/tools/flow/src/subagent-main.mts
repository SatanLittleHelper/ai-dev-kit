import { RESULT_FORMAT } from './subagent-protocol.mts'
import type { TaskInput } from './subagent-task.mts'

const START = 'Не выполняйте стадию сами: запустите субагента (инструмент Agent) и передайте ему текст subagentTask как есть, без правок и пересказа. Модель не указывайте. Сохраните идентификатор субагента из ответа запуска.'

const COMMON_RESULTS = [
  'RESULT: needs-input — задайте пользователю вопрос дословно, с вариантами, и передайте его ответ тому же субагенту через SendMessage по сохранённому идентификатору.',
  'RESULT: skip-proposal — проверьте, что правила стадии из пакета допускают пропуск с названной причиной. Если допускают пропуск, выполните flow skip <стадия> --reason "<причина>". Если не допускают, не выполняйте flow skip, сообщите пользователю причину и ждите его решения.',
  'RESULT: blocked или ответ без RESULT — сообщите причину пользователю, не обходите её; решение за пользователем.',
]

const DOCUMENT_REPLIES = [
  'После каждого flow submit и flow wait разбирайте фактический ответ заново, не предполагая следующего:',
  'approved — стадия закрыта, переходите к следующей; после approved от flow submit flow wait не выполняйте.',
  'pending — выполните flow wait одним фоновым вызовом. Если ответ flow wait — pending с признаком простоя (stall), не повторяйте ожидание сами: сообщите пользователю о простое и спросите, ждать или прервать, как велит skill task-flow.',
  'review-handoff — ревью документа делает основной агент субагентом только для чтения; сам документ не правьте.',
  'review-feedback в обычной итерации — передайте замечания тому же субагенту; после его RESULT: done выполните review record-iteration с решениями по замечаниям и снова flow submit.',
  'review-feedback при исчерпанном лимите кругов — выполните то, что требует instruction ответа (замечания и позиции сторон, flow submit без record-iteration); субагента подключайте только для правок документа.',
  'annotated — передайте замечания человека тому же субагенту; после его RESULT: done выполните flow validate и flow submit и разберите ответ flow submit по этой таблице.',
  'dismissed — стадия остаётся открытой: дальше не продолжайте и сообщите пользователю.',
  'blocked — прочитайте reason и устраните причину, не обходя её.',
  'Субагент во время submit и wait не работает: он завершил ход после RESULT: done и просыпается только по SendMessage. flow wait выполняйте только после pending.',
]

const LOST = 'Если идентификатора субагента нет (контекст основного чата сжат, субагент недоступен, SendMessage вернул ошибку), запустите нового субагента с тем же subagentTask и допишите в его конец:'

const DECISIONS = 'Повтор после blocked, смена профиля сайдкара и смена метода — решения пользователя: передайте их текстом в дополнении. Смену метода выполните командой flow next --method <метод>; сделанное остаётся в рабочем дереве, а задание строится по новому методу.'

function recoveryInstructions(input: TaskInput): string[] {
  if (input.resultKind === 'draft') {
    return [`${LOST} путь текущего черновика ${input.resultPath} (в нём вся накопленная работа: продолжайте правку этого файла) и текст ответа пользователя или замечаний.`, DECISIONS]
  }

  const plan = input.sources.find(source => source.label === 'план')?.path ?? '<путь плана>'
  const sidecar = input.method === 'sidecar-implement'
    ? [`Для sidecar-implement новый субагент начинает с sidecar implement status ${plan} и действует по состоянию (skill kit:sidecar-implement): нет state.json — start; незавершённый handoff (handoff=true) — выполнить запросы и resume --result-file=<файл результатов>, файл обязателен; обычный таймаут без handoff — resume без --result-file, файл запрещён; уже записанные файлы результатов повторно не выполнять.`]
    : []

  return [`${LOST} указание изучить git status и git diff рабочего дерева как уже сделанную работу и продолжить с неё, путь файла-доказательства ${input.resultPath} и текст ответа пользователя. Коммитов нет: сделанное лежит в рабочем дереве.`, ...sidecar, DECISIONS]
}

export function mainAgentInstructions(input: TaskInput): string[] {
  const document = input.resultKind === 'draft'
  const done = document
    ? 'RESULT: done — выполните flow submit и разбирайте фактический ответ по таблице ниже.'
    : `RESULT: done — выполните flow done implement --evidence ${input.resultPath}.`

  return [START, ...RESULT_FORMAT, 'Действия по результату субагента:', done, ...COMMON_RESULTS, ...(document ? DOCUMENT_REPLIES : []), ...recoveryInstructions(input)]
}
