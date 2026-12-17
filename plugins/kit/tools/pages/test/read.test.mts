import assert from 'node:assert/strict'
import test from 'node:test'
import { CliError } from '../src/errors.mts'
import { read } from '../src/read.mts'

const meta = { id: 'web-x', title: 'Страница' }

const ok = (result: ReturnType<typeof read>) => {
  assert.equal(result.result, 'ok')
  return result as Extract<ReturnType<typeof read>, { result: 'ok' }>
}

const page = ['# Тема', 'вступ', '## Итоги проекта', 'текст итогов', '### Подитог', 'детали', '## Другое', 'прочее', ''].join('\n')

test('U3: read без ограничителя отдаёт до 20 КБ', () => {
  const big = `${`${'x'.repeat(99)}\n`.repeat(2000)}`
  const result = ok(read(big, {}, meta))
  assert.ok(Buffer.byteLength(result.text) <= 20 * 1024)
  assert.equal(result.truncated, true)
  assert.ok(result.next)
})

test('U4: --max-bytes до 40 КБ принимается, больше — ошибка', () => {
  const big = `${'x'.repeat(99)}\n`.repeat(2000)
  const result = ok(read(big, { maxBytes: 30000 }, meta))
  assert.ok(Buffer.byteLength(result.text) <= 30000)
  assert.ok(Buffer.byteLength(result.text) > 20 * 1024)
  assert.throws(() => read(big, { maxBytes: 1_000_000 }, meta), (error: unknown) => error instanceof CliError && error.exit === 2 && error.message.includes('40960'))
})

test('U4a: обёртка ответа read не больше 1 КБ', () => {
  const big = `${'x'.repeat(99)}\n`.repeat(2000)
  const result = ok(read(big, {}, { id: 'web-x', title: 'T'.repeat(5000) }))
  assert.ok(Buffer.byteLength(JSON.stringify({ ...result, text: '' })) <= 1024)
})

test('U33: раздел по заголовку включает подразделы', () => {
  const result = ok(read(page, { section: 'Итоги проекта' }, meta))
  assert.ok(result.text.includes('текст итогов') && result.text.includes('детали'))
  assert.ok(!result.text.includes('прочее'))
})

test('U33a: заголовок ищется без учёта регистра', () => {
  const result = ok(read(page, { section: 'итоги ПРОЕКТА' }, meta))
  assert.ok(result.text.startsWith('## Итоги проекта'))
})

test('U33b: корректный --lines включает обе границы', () => {
  const result = ok(read(page, { lines: '2-4' }, meta))
  assert.equal(result.text, 'вступ\n## Итоги проекта\nтекст итогов\n')
})

test('U34: одноимённые заголовки дают needs-input и работают с --section-index', () => {
  const dup = '# A\n## Итоги\nx\n# B\n## Итоги\ny\n'
  const ask = read(dup, { section: 'Итоги' }, meta)
  assert.equal(ask.result, 'needs-input')
  const options = (ask as { options: { index: number; line: number; level: number; path: string }[] }).options
  assert.equal(options.length, 2)
  assert.equal(options[1].path, 'B › Итоги')
  assert.equal(ok(read(dup, { section: 'Итоги', sectionIndex: 2 }, meta)).text, '## Итоги\ny\n')
})

test('U35: некорректные диапазоны дают ошибку с числом строк', () => {
  const hundred = `${Array.from({ length: 100 }, (_, index) => `строка ${index + 1}`).join('\n')}\n`
  for (const lines of ['50-10', '90-500', 'a-b']) {
    assert.throws(() => read(hundred, { lines }, meta), (error: unknown) => error instanceof CliError && error.exit === 2 && error.message.includes('100'), lines)
  }
})

test('U36: непрерывное чтение через next без пропусков и повторов', () => {
  const text = `${'a'.repeat(50)}\n${'я'.repeat(30000)}\nконец\n`
  let from: string | undefined
  let out = ''
  for (let step = 0; step < 20; step += 1) {
    const result = ok(read(text, { from, maxBytes: 20000 }, meta))
    out += result.text
    if (!result.truncated) break
    from = `${result.next!.line}:${result.next!.offset}`
  }
  assert.equal(out, text)
})

test('review: предел read считается по размеру в JSON, а не по сырому тексту', () => {
  const text = `${'"\\'.repeat(60)}\n`.repeat(2000)
  const result = ok(read(text, { maxBytes: 20000 }, meta))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 20000 + 1024)
  assert.equal(result.truncated, true)
})

test('review: read возвращает ревизию, из которой взят текст', () => {
  assert.equal(ok(read('# A\n', {}, { ...meta, revision: 'r1' })).revision, 'r1')
})
