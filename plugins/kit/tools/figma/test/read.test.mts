import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KEY, link, box, text, frame, page, world, twoVersions, twoFiles } from './support.mts'

const deep = frame('1:8', { name: 'Анкета', children: [{ id: '1:9', type: 'GROUP', name: 'g', absoluteBoundingBox: box(), children: [text('1:10', 'Скачать заявление')] }] })
const content = page('0:1', 'Макеты', [frame('1:2', { name: 'Поиск' }), deep, frame('1:20', { name: 'Ошибка' })])

async function loaded() {
  const w = world({ server: { nodes: { '0:1': content } } })
  await w.run('pull', link(), '--page', 'Макеты')
  return w
}

async function read(document: object, argv: string[] = ['1:2'], styles: Record<string, { name: string }> = {}) {
  const w = world({ server: { nodes: { '1:2': document }, styles } })
  await w.run('pull', link())
  return (await w.run('read', ...argv)).answer
}

const BLUE = { r: 0, g: 0, b: 1, a: 1 }
const solid = (color: object) => [{ type: 'SOLID', color }]

const branch = (id: string, content: string) => ({ id, type: 'FRAME', name: id, absoluteBoundingBox: box(), children: [
  { id: `${id}0`, type: 'FRAME', name: 'x', absoluteBoundingBox: box(), children: [text(`${id}00`, content)] },
] })

test('U11: из нескольких записей берёт скачанную позже', async () => {
  const w = await twoVersions()
  const { answer } = await w.run('read', '1:2')
  assert.equal(answer.nodes[0].name, 'Новый экран')
  assert.equal(answer.cachedAt.slice(0, 4), '2027')
})

test('U21: после 429 кэш продолжает читаться', async () => {
  const w = world()
  await w.run('pull', link())
  w.server.fail = () => ({ status: 429 })
  const limited = (await w.run('pull', link('9-9'))).answer
  assert.deepEqual([limited.kind, limited.requestsThisMonth], ['rate-limit', 2])
  assert.equal((await w.run('read', '1:2')).answer.result, 'ok')
})

test('U22: при одинаковом id в двух файлах требует --file', async () => {
  const w = await twoFiles()
  const first = await w.run('read', '1:2')
  assert.equal(first.answer.kind, 'ambiguous')
  assert.match(first.answer.message, /AAA.*BBB/)
  assert.equal((await w.run('read', '1:2', '--file', 'BBB')).answer.result, 'ok')
})

test('U24: находит фрейм по названию и по тексту на экране', async () => {
  const w = await loaded()
  const before = w.calls.length
  for (const query of ['скачать', 'анкета']) {
    const { answer } = await w.run('find', query)
    assert.deepEqual(answer.items, [{ file: 'KEY', node: '1:8', name: 'Анкета', page: 'Макеты' }])
  }
  assert.equal(w.calls.length, before)
})

test('U25: называет нескачанные страницы', async () => {
  const { answer } = await (await loaded()).run('find', 'нет такого')
  assert.deepEqual([answer.items, answer.notCachedPages], [[], ['Иконки']])
})

test('U26: описывает авто-лейаут, геометрию и оформление', async () => {
  const { nodes: [node] } = await read(frame('1:2', {
    absoluteBoundingBox: box(100, 40, 10, 10), layoutMode: 'VERTICAL', itemSpacing: 8, paddingTop: 16, paddingLeft: 24,
    primaryAxisAlignItems: 'CENTER', counterAxisAlignItems: 'MAX', fills: solid(BLUE), strokes: solid(BLUE), strokeWeight: 2, cornerRadius: 4,
    effects: [{ type: 'DROP_SHADOW', offset: { x: 0, y: 2 }, radius: 8, color: BLUE }],
    children: [text('1:3', 'Анкета', { absoluteBoundingBox: box(20, 5, 34, 26) })],
  }))
  assert.deepEqual(node.layout, { direction: 'column', gap: 8, padding: [16, 0, 0, 24], justify: 'center', align: 'end' })
  assert.deepEqual([node.width, node.height, node.strokeWidth, node.radius], [100, 40, 2, 4])
  assert.deepEqual([node.fills, node.strokes], [[{ color: '#0000ff' }], [{ color: '#0000ff' }]])
  assert.deepEqual(node.effects, [{ type: 'drop-shadow', x: 0, y: 2, blur: 8, color: '#0000ff' }])
  const [child] = node.children
  assert.deepEqual([child.x, child.y], [24, 16])
  assert.deepEqual(child.text, { content: 'Анкета', font: 'HSE Sans Regular', size: 16, lineHeight: 20 })
})

test('U27: отдаёт имя стиля рядом со значением', async () => {
  const { nodes: [node] } = await read(
    frame('1:2', { fills: solid(BLUE), styles: { fill: 'S:1' }, children: [text('1:3', 'a', { styles: { text: 'S:2' } })] }),
    ['1:2'], { 'S:1': { name: 'brand/1' }, 'S:2': { name: 'heading/h1' } })
  assert.equal(node.fills[0].style, 'brand/1')
  assert.equal(node.children[0].text.style, 'heading/h1')
})

test('U28: отдаёт смешанное оформление по фрагментам', async () => {
  const mixed = text('1:3', 'см. тут', { characterStyleOverrides: [0, 0, 0, 0, 1, 1, 1], styleOverrideTable: { 1: { fontStyle: 'Bold', fills: solid(BLUE) } } })
  const { nodes: [node] } = await read(frame('1:2', { children: [mixed] }))
  assert.equal(node.children[0].text.content, 'см. тут')
  assert.deepEqual(node.children[0].text.segments, [{ content: 'см. ' }, { content: 'тут', font: 'HSE Sans Bold', color: '#0000ff' }])

  // эмодзи занимает две единицы UTF-16 и не должен сдвигать оформление
  const emoji = text('1:3', '🙂 тут', { characterStyleOverrides: [0, 0, 0, 1, 1, 1], styleOverrideTable: { 1: { fontStyle: 'Bold' } } })
  const second = await read(frame('1:2', { children: [emoji] }))
  assert.deepEqual(second.nodes[0].children[0].text.segments, [{ content: '🙂 ' }, { content: 'тут', font: 'HSE Sans Bold' }])

  // отступ между абзацами описывается, ссылка на стиль — не потеря оформления
  const spaced = text('1:3', 'см. тут', { style: { fontFamily: 'HSE Sans', fontStyle: 'Regular', paragraphSpacing: 8 }, characterStyleOverrides: [0, 0, 0, 0, 1, 1, 1], styleOverrideTable: { 1: { paragraphSpacing: 4, inheritFillStyleId: '9:9' } } })
  const third = await read(frame('1:2', { children: [spaced] }))
  assert.equal(third.nodes[0].children[0].text.paragraphSpacing, 8)
  assert.equal(third.nodes[0].children[0].text.segments[1].paragraphSpacing, 4)
  assert.deepEqual(third.unsupported, [])
})

test('U29: перечисляет шрифты без повторов', async () => {
  const bold = { style: { fontFamily: 'HSE Sans', fontStyle: 'Bold' } }
  const { fonts } = await read(frame('1:2', { children: [text('1:3', 'a'), text('1:4', 'b', bold), text('1:5', 'c', bold)] }))
  assert.deepEqual(fonts, ['HSE Sans Bold', 'HSE Sans Regular'])
})

test('U30: пропускает скрытые слои и перечисляет неописываемое', async () => {
  const item = (id: string, extra: object) => ({ id, type: 'FRAME', name: id, absoluteBoundingBox: box(), ...extra })
  const answer = await read(frame('1:2', { children: [
    item('2:1', { visible: false }), item('2:2', { isMask: true }), item('2:3', { type: 'WIDGET' }), item('2:4', { effects: [{ type: 'NOISE' }] }),
  ] }))
  assert.deepEqual(answer.nodes[0].children.map((child: any) => child.id), ['2:2', '2:3', '2:4'])
  assert.deepEqual(answer.unsupported.map((entry: any) => entry.id), ['2:2', '2:3', '2:4'])
})

test('U31: read узла с --depth отдаёт только эту ветку и глубину', async () => {
  const answer = await read(frame('1:2', { children: [branch('3:1', 'первая'), branch('3:2', 'вторая')] }), ['3:1', '--depth', '1'])
  assert.equal(answer.nodes[0].id, '3:1')
  assert.equal(answer.nodes[0].children[0].hiddenChildren, 1)
  assert.doesNotMatch(JSON.stringify(answer), /3:2|первая|вторая/)
})

test('U32: ограничивает ответ по размеру', async () => {
  const many = Array.from({ length: 50 }, (_, index) => text(`4:${index}`, 'x'.repeat(200)))
  const answer = await read(frame('1:2', { children: many }), ['1:2', '--max-bytes', '1200'])
  assert.equal(answer.truncated, true)
  assert.equal(answer.omitted.total, 50)
  assert.ok(Buffer.byteLength(JSON.stringify(answer)) <= 1200)
})

test('U44: read сообщает о разных версиях', async () => {
  const w = world({ server: { nodes: { '1:2': frame('1:2'), '1:5': frame('1:5') } } })
  await w.run('pull', link('1-2'))
  w.server.version = 'v2'
  await w.run('pull', link('1-5'))
  assert.equal((await w.run('read', '1:2', '1:5')).answer.mixedVersions, true)
})
