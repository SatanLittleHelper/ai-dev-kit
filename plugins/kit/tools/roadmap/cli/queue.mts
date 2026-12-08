import { parseArgs } from 'node:util'
import { answerQuestion, askQuestion, dropTask, initQueue, nextBatch, setTask, showQueue } from '../src/queue.mts'
import { blocked, errorMessage } from '../src/types.mts'

const COMMANDS = 'init, status, next, set, drop, ask, answer'
const text = { type: 'string' } as const

export function runQueue(root: string, argv: string[]) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: {
      list: text, mode: text, 'new-steps': text, exclude: text, replace: { type: 'boolean' },
      status: text, draft: text, target: text, folder: text, reason: text,
      question: text, assumption: text, context: text, answer: text, text: { type: 'boolean' },
    } })
  } catch (error) {
    return blocked(errorMessage(error))
  }
  const { values, positionals: [command, target] } = parsed

  switch (command) {
    case 'init':
      return initQueue(root, target, { ...values, newSteps: values['new-steps'] })
    case 'status':
      return showQueue(root)
    case 'next':
      return nextBatch(root)
    case 'set':
      return setTask(root, target ?? '', values)
    case 'drop':
      return dropTask(root, target ?? '')
    case 'ask':
      return askQuestion(root, target ?? '', values)
    case 'answer':
      return answerQuestion(root, target ?? '', values.answer)
    default:
      return blocked(`Укажите команду очереди: ${COMMANDS}.`)
  }
}
