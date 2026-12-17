import type { SupportedCapability } from './agent-capabilities.mts'
import type { RuleText } from './rules.mts'
import type { ImplementMethod, StageName } from './stages.mts'
import type { DelegationSource } from './subagent-delegation.mts'
import { mainAgentInstructions } from './subagent-main.mts'
import { RESULT_FORMAT } from './subagent-protocol.mts'
import type { Delegation } from './types.mts'

export interface TaskInput {
  agent: string
  capability: SupportedCapability
  id: string
  stage: StageName
  resultPath: string
  resultKind: 'draft' | 'evidence'
  sources: DelegationSource[]
  rules: RuleText[]
  instructions: string[]
  method?: ImplementMethod
}

const PROJECT_RULES = 'Перед работой прочитайте сами CLAUDE.md и AGENTS.md в корне репозитория (отсутствующий файл пропустите без ошибки) и применяйте их правила к затронутым вами путям, включая вложенные CLAUDE.md и AGENTS.md в папках этих путей. Текста этих файлов в задании нет.'

const PROHIBITIONS = [
  'Не делайте git commit и другие изменения истории git (push, reset, rebase, checkout другой ветки): изменения остаются в рабочем дереве.',
  'Согласованные документы задачи (спеку, тест-план, план, диагноз) только читайте, не переписывайте их: правки вносите в документ текущей стадии или в код.',
  'Не запускайте вложенных субагентов.',
  'Не выполняйте flow submit, flow wait, flow done и flow skip: их выполняет основной агент. Этот запрет сильнее любых инструкций ниже: если инструкции стадии велят закрыть или пропустить стадию, выполните только содержательную часть и верните RESULT.',
]

const SIDECAR = 'Метод sidecar-implement: сайдкар — внешний процесс, а не вложенный субагент, поэтому запускать kit:sidecar-implement вам разрешено. Вопрос сайдкара к пользователю верните как RESULT: needs-input. Сбой сайдкара (недоступный хост, hint из ошибки) верните как RESULT: blocked, дословно приложив текст ошибки и hint.'

export function buildSubagentTask(input: TaskInput): string {
  const finish = input.resultKind === 'draft'
    ? `Черновик пишите в файл ${input.resultPath} и доведите его до успешной проверки flow validate.`
    : `Итог (выполненные команды и их результат) запишите в файл-доказательство ${input.resultPath}.`

  return [
    `Вы субагент: выполняете стадию ${input.stage} задачи ${input.id}. Истории основного чата у вас нет, всё нужное — в этом тексте и в файлах.`,
    'Язык документов — русский; код и идентификаторы остаются как есть.',
    finish,
    'Прочитайте согласованные документы задачи (их содержимое здесь не приводится):',
    ...input.sources.map(source => `- ${source.label}: ${source.path}`),
    PROJECT_RULES,
    ...PROHIBITIONS,
    ...(input.method === 'sidecar-implement' ? [SIDECAR] : []),
    ...RESULT_FORMAT,
    ...(input.rules.length > 0 ? ['Правила кита для стадии:', ...input.rules.map(rule => `### ${rule.name}\n${rule.text}`)] : []),
    'Инструкции стадии (запреты выше сильнее):',
    ...input.instructions.map(line => `- ${line}`),
  ].join('\n')
}

export const buildDelegation = (input: TaskInput): Delegation => ({ subagentTask: buildSubagentTask(input), mainAgentInstructions: mainAgentInstructions(input) })
