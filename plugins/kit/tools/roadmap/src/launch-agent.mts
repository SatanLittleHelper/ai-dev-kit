export type AgentKind = 'prefixed' | 'plain'

export const agentKind = (agent: string): AgentKind => agent.startsWith('opencode') ? 'plain' : 'prefixed'

export function sessionPrompt({ roadmap, id, agent, ticket, ticketFromLaunch }: {
  roadmap: string
  id: string
  agent: string
  ticket?: string
  ticketFromLaunch?: boolean
}): string {
  const skill = agentKind(agent) === 'plain' ? 'roadmap' : 'kit:roadmap'
  const key = ticket
    ? ` Тикет: ${ticket}${ticketFromLaunch ? `, передай его в pick флагом --ticket ${ticket}` : ''}.`
    : ' Работа без тикета: выбор сделан при запуске, про Jira не спрашивай, вызови pick без --ticket и веди flow с --no-tracker.'
  return `Используй скилл ${skill}: возьми шаг ${id} роадмапа ${roadmap}.${key}`
}
