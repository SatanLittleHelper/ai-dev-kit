import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { KEY, link, png, git, box, text, frame, page, world, twoVersions, type World } from './support.mts'

const OUT = 'refs/page.png'

async function prepared(extra: object = {}, version: string | null = 'v1') {
  const w = world({ server: { nodes: { '1:2': frame('1:2', extra) }, version: version ?? undefined } })
  await w.run('pull', link())
  return w
}
const meta = (w: World, name = 'refs/page.figma.json') => JSON.parse(readFileSync(join(w.cwd, name), 'utf8'))
const spoil = (w: World) => writeFileSync(join(w.cwd, OUT), png(200, 100, 7))
const hints = async (w: World) => (await w.run('check', 'refs')).answer.problems[0].restore.join('\n')
const commit = (w: World) => { git(w.cwd, 'add', 'refs'); git(w.cwd, 'commit', '-qm', 'refs') }

test('U19: render и baseline берут ту же позднюю запись, что и read', async () => {
  const w = await twoVersions()
  await w.run('render', '1:2', '--format', 'png')
  assert.match(w.tier1().at(-1)!, /version=v2/)
  await w.run('baseline', '1:2', '--out', 'refs/a.png')
  const meta = JSON.parse((await import('node:fs')).readFileSync(join(w.cwd, 'refs/a.figma.json'), 'utf8'))
  assert.equal(meta.version, 'v2')

  // та же версия, но узел изменился: прежняя картинка не годится
  w.server.nodes['1:2'] = frame('1:2', { opacity: 0.5 })
  w.now = new Date('2027-02-01T00:00:00Z')
  await w.run('refresh', link())
  const before = w.tier1().length
  await w.run('baseline', '1:2', '--out', 'refs/b.png')
  assert.equal(w.tier1().length - before, 1)
})

test('U23: каждая команда называет дату и число запросов', async () => {
  const w = world({ server: { nodes: { '1:2': frame('1:2', { children: [text('1:3', 'Привет', { fills: [{ type: 'IMAGE', imageRef: 'refA' }] })] }) } } })
  const commands = [['pull', link()], ['find', 'Привет'], ['render', '1:2', '--format', 'png'], ['fills', '1:2'], ['status'],
    ['refresh', link()], ['baseline', '1:2', '--out', 'refs/a.png'], ['check', 'refs'], ['clean']]
  for (const command of commands) {
    const { answer } = await w.run(...command)
    assert.equal(typeof answer.requestsThisMonth, 'number', command[0])
    assert.ok('cachedAt' in answer, command[0])
    assert.equal(answer.cachedAt === null, command[0] === 'clean', command[0])
  }
})

test('U42: пишет эталон из рендера в кэше и метаданные', async () => {
  const w = await prepared()
  await w.run('render', '1:2', '--format', 'png')
  const before = w.calls.length
  await w.run('baseline', '1:2', '--out', OUT)
  const file = readFileSync(join(w.cwd, OUT))
  assert.deepEqual(file, png())
  const data = meta(w)
  assert.match(data.url, /node-id=1-2/)
  assert.deepEqual([data.version, data.width, data.height, data.scale, data.verified], ['v1', 100, 50, 2, false])
  assert.equal(data.sha256, createHash('sha256').update(file).digest('hex'))
  assert.equal(w.calls.length, before)
})

test('U43: без версии записи помечает unverified', async () => {
  for (const version of [null, 'v1']) {
    const w = await prepared({}, version)
    const rendered = await w.run('render', '1:2', '--format', 'png')
    const written = await w.run('baseline', '1:2', '--out', OUT)
    assert.equal(rendered.answer.unverified, true)
    assert.equal(written.answer.unverified, true)
    assert.ok(written.answer.warning)
    assert.equal(meta(w).verified, false)
    assert.equal(new URL(w.tier1().at(-1)!).searchParams.get('version'), version)
  }
})

test('U45: рендерит, если картинки в кэше нет', async () => {
  const w = await prepared()
  const before = w.tier1().length
  await w.run('baseline', '1:2', '--out', OUT)
  assert.equal(w.tier1().length - before, 1)
  assert.equal(existsSync(join(w.cwd, OUT)), true)
})

test('U46: принимает компонент и инстанс, отклоняет прочие узлы', async () => {
  for (const type of ['COMPONENT', 'INSTANCE']) {
    const w = await prepared({ type })
    assert.equal((await w.run('baseline', '1:2', '--out', OUT)).exit, 0)
  }
  const w = await prepared({ children: [text('1:3', 'a')] })
  const { answer } = await w.run('baseline', '1:3', '--out', OUT)
  assert.equal(answer.kind, 'usage')
  assert.equal(existsSync(join(w.cwd, 'refs')), false)
})

test('U47: отказывает, если Figma уменьшила картинку', async () => {
  const w = await prepared({ absoluteBoundingBox: box(400, 200) })
  assert.equal((await w.run('baseline', '1:2', '--out', OUT)).answer.kind, 'size')
  assert.equal(existsSync(join(w.cwd, 'refs')), false)
})

test('U48: check проходит для нетронутых и падает на изменённом или пропавшем', async () => {
  const w = await prepared()
  for (const name of ['page', 'second', 'third']) await w.run('baseline', '1:2', '--out', `refs/${name}.png`)
  const clean = await w.run('check', 'refs')
  assert.deepEqual([clean.exit, clean.answer.checked], [0, 3])
  // эталон заменён согласованным скриншотом приложения, макет лежит рядом
  writeFileSync(join(w.cwd, 'refs/page.mockup.png'), readFileSync(join(w.cwd, OUT)))
  spoil(w)
  const replaced = await w.run('check', 'refs')
  assert.deepEqual([replaced.exit, replaced.answer.checked], [0, 3])
  rmSync(join(w.cwd, 'refs/page.mockup.png'))
  spoil(w)
  rmSync(join(w.cwd, 'refs/second.png'))
  rmSync(join(w.cwd, 'refs/third.figma.json'))
  const broken = await w.run('check', 'refs')
  assert.equal(broken.exit, 1)
  assert.deepEqual(broken.answer.problems.map((item: any) => item.path), ['refs/page.png', 'refs/second.png', 'refs/third.png'])
})

test('U49: советует выполнимое восстановление', async () => {
  const w = await prepared()
  await w.run('baseline', '1:2', '--out', OUT)
  spoil(w)
  assert.match(await hints(w), /^baseline '1:2' --file KEY --out refs\/page\.png/)
  await w.run('clean')
  assert.match(await hints(w), /pull 'https:\/\/www\.figma\.com\/design\/KEY\/.*', затем baseline '1:2'/)
})

test('U50: предлагает git restore только для закоммиченного эталона', async () => {
  const committed = await prepared()
  await committed.run('baseline', '1:2', '--out', OUT)
  commit(committed)
  spoil(committed)
  assert.match(await hints(committed), /git restore refs\/page\.png/)

  const fresh = await prepared()
  await fresh.run('baseline', '1:2', '--out', OUT)
  spoil(fresh)
  assert.doesNotMatch(await hints(fresh), /git restore/)

  const updated = await prepared()
  await updated.run('baseline', '1:2', '--out', OUT)
  commit(updated)
  writeFileSync(join(updated.cwd, 'refs/page.figma.json'), readFileSync(join(updated.cwd, 'refs/page.figma.json'), 'utf8') + '\n')
  spoil(updated)
  assert.doesNotMatch(await hints(updated), /git restore/)
})
