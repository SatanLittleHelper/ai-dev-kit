import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { TOKEN, link, frame, page, world, twoFiles } from './support.mts'

const cached = (cwd: string, key = 'KEY') => existsSync(join(cwd, 'tmp/figma', key, 'entries'))

test('U10: прерванное обновление оставляет прежнюю запись', async () => {
  const w = world()
  await w.run('pull', link())
  w.server.version = 'v2'
  w.server.fail = () => new Error('обрыв')
  const before = w.calls.length
  const failed = await w.run('refresh', link())
  assert.equal(failed.exit, 1)
  assert.equal(failed.answer.kind, 'network')
  assert.ok(w.calls.length > before)
  delete w.server.fail
  const { answer } = await w.run('read', '1:2')
  assert.equal(answer.nodes[0].name, 'Экран')
})

test('U15: clean удаляет кэш только указанного файла', async () => {
  const w = await twoFiles()
  await w.run('clean', 'AAA')
  assert.deepEqual([cached(w.cwd, 'AAA'), cached(w.cwd, 'BBB')], [false, true])
})

test('U20: clean без ключа удаляет весь кэш', async () => {
  const w = await twoFiles()
  await w.run('clean')
  assert.deepEqual([cached(w.cwd, 'AAA'), cached(w.cwd, 'BBB')], [false, false])
})

test('U39: status показывает отставшие записи', async () => {
  const w = world({ server: { nodes: { '1:2': frame('1:2'), '1:5': frame('1:5') } } })
  await w.run('pull', link('1-2'))
  w.server.version = 'v2'
  await w.run('pull', link('1-5'))
  const before = w.tier1().length
  const { answer } = await w.run('status')
  const outdated = Object.fromEntries(answer.files[0].entries.map((entry: any) => [entry.node, entry.outdated]))
  assert.deepEqual(outdated, { '1:2': true, '1:5': false })
  assert.equal(w.tier1().length, before)
})

test('U40: refresh перекачивает записи, узлы — одной пачкой', async () => {
  const w = world({ server: { nodes: { '0:1': page('0:1', 'Макеты', []), '0:2': page('0:2', 'Иконки', []), '1:2': frame('1:2'), '1:5': frame('1:5') } } })
  for (const node of ['0-1', '1-2', '1-5']) await w.run('pull', link(node))
  w.server.version = 'v2'
  const before = w.tier1().length
  await w.run('refresh', link())
  assert.equal(w.tier1().length - before, 2)
  assert.equal((await w.run('pull', link('1-5'))).answer.version, 'v2')

  // оглавление перекачивается вместе с изменившимся файлом, и find называет новую страницу
  await w.run('pull', 'https://www.figma.com/design/KEY/name', '--page', 'Иконки')
  w.server.pages = [...w.server.pages, page('0:3', 'Новая', [])]
  w.server.version = 'v3'
  await w.run('refresh', link())
  assert.ok((await w.run('find', 'x')).answer.notCachedPages.includes('Новая'))
})

test('U41: status сообщает, задан ли токен', async () => {
  const without = await world({ env: {} }).run('status')
  const withToken = await world().run('status')
  assert.deepEqual([without.answer.token, withToken.answer.token], [false, true])
  assert.equal(JSON.stringify(withToken).includes(TOKEN), false)
})
