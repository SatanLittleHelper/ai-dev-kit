import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addInstructions, guard } from './pr-flow-opencode/hooks.ts'

const user = (text, id = text) => ({ id, role: 'user', content: [{ type: 'text', text }] })
const typed = messages => messages.filter(message => message.role === 'user').map(message => ({ id: message.id, type: 'user', text: message.content[0].text }))
const call = { role: 'assistant', content: [{ type: 'tool-call', name: 'shell' }] }
const onMain = () => ({ git: async args => (args[0] === 'branch' ? 'main' : undefined), readFile: async () => undefined })

test('U19 к просьбе о ПР добавлен один блок, он остаётся после ответа', () => {
  const messages = [user('сделай ПР'), call, user('да, имя подходит')]
  const stored = typed(messages)
  addInstructions({ messages }, 'ИНСТРУКЦИИ', stored)
  addInstructions({ messages }, 'ИНСТРУКЦИИ', stored)
  assert.deepEqual(messages[0].content.map(part => part.text), ['сделай ПР', 'ИНСТРУКЦИИ'])
})

test('U20 к сообщениям без просьбы о ПР ничего не добавляется', () => {
  const messages = [user('объясни этот файл'), call]
  addInstructions({ messages }, 'ИНСТРУКЦИИ', typed(messages))
  assert.deepEqual(messages, [user('объясни этот файл'), call])
})

test('U20 служебные сообщения и вложения не считаются просьбой о ПР', () => {
  const messages = [user('<conversation-checkpoint> сделай ПР', 'a'), user('gh help: create a PR', 'b'), user('объясни скилл\nopen PR', 'c')]
  const stored = [{ id: 'a', type: 'compaction' }, { id: 'b', type: 'shell' }, { id: 'c', type: 'user', text: 'объясни скилл' }]
  addInstructions({ messages }, 'ИНСТРУКЦИИ', stored)
  assert.deepEqual(messages.map(message => message.content.length), [1, 1, 1])
})

test('U21 коммит в trunk не запускается', async () => {
  await assert.rejects(guard({ tool: 'shell', input: { command: 'git commit -m x' } }, '/p', onMain), /pr-flow: .*trunk/)
})

test('U22 чужие инструменты пропускаются', async () => {
  await guard({ tool: 'read', input: { command: 'git commit -m x' } }, '/p', onMain)
})

test('U23 внутренняя ошибка не блокирует команду', async () => {
  const broken = () => ({ git: async () => { throw new Error('boom') }, readFile: async () => undefined })
  await guard({ tool: 'shell', input: { command: 'git commit -m x' } }, '/p', broken)
})
