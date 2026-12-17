import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contentLines, findDuplicates } from '../src/validators/duplicates.mts'

const block = (count: number, width: number, tag: string): string[] => Array.from({ length: count }, (_, index) => `${tag}${index}`.padEnd(width, 'x'))

const compare = (current: string[], previous: string[]) => findDuplicates(contentLines(current.join('\n'), true).lines, contentLines(previous.join('\n'), false).lines)

const span = (from: number, to: number) => ({ from, to })

test('U8: восемь строк и 400 символов — совпадение с диапазонами обоих документов', () => {
  const body = block(8, 50, 'a')

  assert.deepEqual(compare(['# A', ...body], ['# B', 'вставка', ...body]), [{ current: span(2, 9), previous: span(3, 10) }])
})

test('U9: семь строк не достигают порога', () => {
  const body = block(7, 80, 'a')

  assert.deepEqual(compare(body, body), [])
})

test('U10: 399 символов не достигают порога', () => {
  const body = [...block(7, 50, 'a'), 'k'.padEnd(49, 'k')]

  assert.deepEqual(compare(body, body), [])
})

test('U11: нормализация сохраняет исходные диапазоны', () => {
  const body = block(8, 50, 'a')
  const current = ['# X', '', '```ts', `  ${body[0]}  `, `\t${body[1]}`, body[2], body[3], '', body[4], `${body[5]}   `, body[6], body[7], '```']

  assert.deepEqual(compare(current, ['# Y', ...body]), [{ current: span(4, 12), previous: span(2, 9) }])
})

test('U12: внутренние различия и регистр не нормализуются', () => {
  const body = block(8, 50, 'a')

  assert.deepEqual(compare(body, body.map((text, index) => (index === 4 ? text.toUpperCase() : text))), [])
  assert.deepEqual(compare(body, body.map((text, index) => (index === 4 ? text.replace('x', 'y') : text))), [])
})

test('U13: обоснованное исключение действует только внутри маркеров', () => {
  const required = block(8, 50, 'c')
  const other = block(8, 50, 'd')
  const current = ['<!-- duplicate-check:ignore обязательный пример -->', ...required, '<!-- duplicate-check:end -->', ...other]
  const parsed = contentLines(current.join('\n'), true)

  assert.deepEqual(parsed.problems, [])
  assert.deepEqual(findDuplicates(parsed.lines, contentLines([...required, ...other].join('\n'), false).lines), [{ current: span(11, 18), previous: span(9, 16) }])
})

test('U14: некорректные маркеры исключения дают ошибку', () => {
  const problemsOf = (...lines: string[]) => contentLines(lines.join('\n'), true).problems

  assert.match(problemsOf('<!-- duplicate-check:ignore -->', 'текст', '<!-- duplicate-check:end -->').join(' '), /без причины/)
  assert.match(problemsOf('<!-- duplicate-check:ignore причина -->', 'текст').join(' '), /не закрыто/)
  assert.match(problemsOf('<!-- duplicate-check:ignore а -->', '<!-- duplicate-check:ignore б -->', '<!-- duplicate-check:end -->').join(' '), /вложено/)
  assert.match(problemsOf('текст', '<!-- duplicate-check:end -->').join(' '), /без открывающего/)
  assert.match(problemsOf('<!-- duplicate-check:skip причина -->').join(' '), /Некорректный маркер/)
})

test('U15: вложенные результаты не выводятся, пересекающиеся и отдельные сохраняются в стабильном порядке', () => {
  const repeated = block(8, 50, 's')
  assert.deepEqual(compare([...repeated, ...repeated], [...repeated, ...repeated]), [{ current: span(1, 16), previous: span(1, 16) }])

  const long = block(12, 50, 'l')
  const other = block(8, 50, 'q')
  const current = [...long, 'отдельная-строка-текущего', ...other]
  const previous = [...long.slice(0, 10), 'отдельная-строка-предыдущего-1', ...long.slice(4), 'отдельная-строка-предыдущего-2', ...other]
  const expected = [
    { current: span(1, 10), previous: span(1, 10) },
    { current: span(5, 12), previous: span(12, 19) },
    { current: span(14, 21), previous: span(21, 28) },
  ]

  assert.deepEqual(compare(current, previous), expected)
  assert.deepEqual(compare(current, previous), expected)
})

test('U16: проза и код сравниваются, отдельные HTML-комментарии не учитываются', () => {
  const prose = block(8, 50, 'p')
  const code = block(8, 50, 'c')
  const current = [...prose.slice(0, 4), '<!-- один -->', ...prose.slice(4), 'разделитель-текущего', '```ts', ...code, '```']
  const previous = ['```js', ...code, '```', 'разделитель-предыдущего', ...prose.slice(0, 4), '<!-- другой -->', ...prose.slice(4)]

  assert.deepEqual(compare(current, previous), [
    { current: span(1, 9), previous: span(12, 20) },
    { current: span(12, 19), previous: span(2, 9) },
  ])
})

test('U17: короткие ссылки, идентификаторы и шаблонные заголовки не дают совпадений', () => {
  const short = ['## Тест-кейсы', ...Array.from({ length: 12 }, (_, index) => `[ссылка ${index}](docs/a.md)`), 'U1', 'U2', '## Не покрываем']

  assert.deepEqual(compare(short, short), [])
})
