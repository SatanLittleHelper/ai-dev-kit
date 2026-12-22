import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { KEY, link, png, frame, world } from './support.mts'

const NODES = { '1:2': frame('1:2'), '1:5': frame('1:5'), '1:7': frame('1:7') }
const slurp = (cwd: string, path: string) => readFileSync(join(cwd, path), 'utf8')

async function three() {
  const w = world({ server: { nodes: { '0:1': { id: '0:1', type: 'CANVAS', name: 'Макеты', children: Object.values(NODES) } } } })
  await w.run('pull', link('0-1'))
  return w
}

const pictured = () => world({ server: { nodes: { '1:2': frame('1:2', { children: [
  { id: '5:1', type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'refA' }] },
  { id: '5:2', type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'refB' }] },
] }) } } })

test('U4: картинка скачивается без токена', async () => {
  const w = world()
  await w.run('pull', link())
  await w.run('render', '1:2', '--format', 'png')
  const download = w.calls.find(call => call.url.startsWith('https://files.example/'))!
  assert.equal(download.headers, undefined)
})

test('U16: называет дату кэша и число запросов за месяц', async () => {
  const w = world({ server: { nodes: { '1:2': frame(), '1:5': frame('1:5') } } })
  w.now = new Date('2026-11-05T00:00:00Z')
  await w.run('pull', link())
  w.now = new Date('2026-12-05T00:00:00Z')
  await w.run('pull', link('1-5'))
  await w.run('render', '1:5', '--format', 'png')
  const { answer } = await w.run('read', '1:5')
  assert.equal(answer.requestsThisMonth, 2)
  assert.equal(answer.cachedAt.slice(0, 10), '2026-12-05')
})

test('U33: рендерит пачку узлов одним запросом с версией записи', async () => {
  const w = await three()
  for (const format of ['png', 'svg']) {
    const before = w.tier1().length
    const { answer } = await w.run('render', '1:2', '1:5', '1:7', '--format', format)
    const sent = w.tier1().slice(before)
    assert.equal(sent.length, 1)
    const query = new URL(sent[0]).searchParams
    assert.deepEqual([query.get('ids'), query.get('version'), query.get('format'), query.get('scale')], ['1:2,1:5,1:7', 'v1', format, format === 'png' ? '2' : null])
    if (format === 'svg') for (const image of answer.images) assert.match(slurp(w.cwd, image.path), new RegExp(`id="${image.node}"`))
  }
})

test('U34: готовое берёт из кэша, разные версии — отдельными запросами', async () => {
  const w = world({ server: { nodes: { ...NODES } } })
  await w.run('pull', link('1-2'))
  await w.run('pull', link('1-5'))
  w.server.version = 'v2'
  await w.run('pull', link('1-7'))
  await w.run('render', '1:2', '--format', 'svg')
  const before = w.tier1().length
  const { answer } = await w.run('render', '1:2', '1:5', '1:7', '--format', 'svg')
  assert.equal(w.tier1().length - before, 2)
  assert.equal(answer.mixedVersions, true)
})

test('U35: называет неотрендеренный узел и сохраняет остальные', async () => {
  const w = await three()
  w.server.images = ids => Object.fromEntries(ids.map(id => [id, id === '1:5' ? null : `https://files.example/svg/${id}`]))
  const { answer } = await w.run('render', '1:2', '1:5', '1:7', '--format', 'svg')
  assert.equal(answer.kind, 'render')
  assert.match(answer.message, /1:5/)
  assert.equal(readdirSync(join(w.cwd, 'tmp/figma/KEY/renders')).some(name => name.startsWith('1-7@v1-')), true)
})

test('U36: при недоступной версии не рендерит текущую молча', async () => {
  const w = await three()
  w.server.fail = () => ({ status: 400, err: 'Invalid version' })
  const before = w.tier1().length
  const { answer } = await w.run('render', '1:2', '--format', 'png')
  assert.equal(answer.kind, 'version')
  assert.match(answer.message, /refresh/)
  assert.equal(w.tier1().length - before, 1)
})

test('U37: fills скачивает картинки из заливок узлов', async () => {
  const w = pictured()
  await w.run('pull', link())
  const { answer } = await w.run('fills', '1:2')
  assert.equal(answer.images.length, 2)
  const before = w.calls.length
  await w.run('fills', '1:2')
  assert.equal(w.calls.length, before)
})

test('U38: fills при отказе API называет причину', async () => {
  const w = pictured()
  await w.run('pull', link())
  w.server.fail = () => ({ status: 403, err: 'Forbidden' })
  const { answer } = await w.run('fills', '1:2')
  assert.equal(answer.kind, 'access')
  assert.equal(existsSync(join(w.cwd, 'tmp/figma/KEY/fills')), false)
})
