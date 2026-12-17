// Таблица возможностей агентов: решение о делегировании стадий субагентам. Поддержка подтверждается проверкой R6 на живом агенте.
export interface SupportedCapability {
  supported: true
  // Инструмент запуска субагента.
  launchTool: string
  // Способ продолжить диалог с тем же субагентом; null — «продолжения нет».
  continueTool: string | null
  // Делегируется ли метод implement sidecar-implement.
  sidecarImplement: boolean
  verifiedVersion?: string
  // Принятое ограничение вложенности для конфигурации с разрешённой глубиной.
  nesting: string
}

export interface UnsupportedCapability {
  supported: false
  // Начинается с «условие N:» — какое из трёх условий R1 не выполнено.
  reason: string
  verifiedVersion?: string
}

export type AgentCapability = SupportedCapability | UnsupportedCapability
export type CapabilityTable = Readonly<Record<string, AgentCapability>>

const TEXT_ONLY_NESTING = 'При разрешённой глубине вложенности технической защиты нет: остаётся текстовый запрет в задании без гарантии обнаружения нарушения; ограничение принято и докладывается пользователю.'

export const AGENT_CAPABILITIES: CapabilityTable = {
  claude: { supported: true, launchTool: 'Agent', continueTool: 'SendMessage', sidecarImplement: true, nesting: TEXT_ONLY_NESTING },
  opencode: { supported: false, verifiedVersion: '2.6.0', reason: 'условие 1: запуск субагента OpenCode и возврат блока RESULT не подтверждены живой проверкой.' },
  codex: { supported: false, verifiedVersion: '0.178', reason: 'условие 1: запуск субагента Codex и возврат блока RESULT не подтверждены живой проверкой.' },
}

// Запись агента; undefined — агента нет в таблице. Обход прототипа исключён.
export const capabilityOf = (table: CapabilityTable, agent: string): AgentCapability | undefined => (Object.hasOwn(table, agent) ? table[agent] : undefined)
