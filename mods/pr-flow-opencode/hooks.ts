import { resolve } from 'node:path'
import { checkCommand } from '../../plugins/kit/tools/pr-flow/src/check.ts'
import type { Verdict } from '../../plugins/kit/tools/pr-flow/src/check.ts'
import { wantsPr } from '../../plugins/kit/tools/pr-flow/src/commands.ts'
import { nodePorts } from '../../plugins/kit/tools/pr-flow/src/node.ts'

type Part = { type: string; text?: string }
type Message = { id?: string; role: string; content: readonly Part[] }
type Stored = { id: string; type: string; text?: string }
type Context = { messages: Message[] }
type ToolCall = { tool: string; input: unknown }

// Блок прикрепляется к самой просьбе, как в Claude Code: так он переживает ответы пользователя в ходе потока.
// В запросе модели роль `user` есть и у сводок, вывода shell и текстов скиллов, поэтому просьба ищется
// только в сохранённых сообщениях типа `user`: там лишь то, что набрал пользователь.
export function addInstructions(event: Context, instructions: string, stored: readonly Stored[]): void {
  const requests = new Set(stored.filter(message => message.type === 'user' && wantsPr(message.text ?? '')).map(message => message.id))
  event.messages.forEach((message, index) => {
    if (message.id === undefined || !requests.has(message.id) || message.content.some(part => part.text === instructions)) return
    event.messages[index] = { ...message, content: [...message.content, { type: 'text', text: instructions }] }
  })
}

export async function guard(event: ToolCall, directory: string, ports = nodePorts): Promise<void> {
  const input = event.input as { command?: unknown; workdir?: unknown } | undefined
  if (event.tool !== 'shell' || typeof input?.command !== 'string') return
  const cwd = typeof input.workdir === 'string' ? resolve(directory, input.workdir) : directory

  // Поломка проверки не должна останавливать работу пользователя.
  const verdict = await checkCommand(ports(cwd), input.command).catch((): Verdict => ({}))
  if (verdict.problem) throw new Error(`pr-flow: ${verdict.problem}`)
}
