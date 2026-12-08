import { join } from 'node:path'

// OpenCode называет MCP-инструмент `<сервер>_<инструмент>`.
export function guard(event: { tool: string }, kitRoot: string): void {
  if (!/_jira_/.test(event.tool)) return
  const cli = join(kitRoot, 'plugins/kit/tools/jira/cli/main.mts')
  throw new Error(
    `Jira MCP не работает. Используй CLI кита: node "${cli}" <команда> ` +
      '(status, get <ключ> --with-description, create, comment, edit, transition). ' +
      'Перед create, comment и edit вызови скилл jira-writer. ' +
      'Если нужной команды в CLI нет, скажи об этом пользователю и не обходи запрет.',
  )
}
