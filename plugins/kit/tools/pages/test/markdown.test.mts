import assert from 'node:assert/strict'
import test from 'node:test'
import { convert } from '../src/markdown.mts'

test('U5: структура Confluence переходит в Markdown целиком', () => {
  const xhtml = '<h1>Заголовок</h1><h2>Раздел</h2>'
    + '<p>Текст с <a href="https://x.example/a">ссылкой</a> и <strong>жирным</strong>.</p>'
    + '<ul><li>один<ul><li>вложенный</li></ul></li><li>два</li></ul>'
    + '<table><tbody><tr><th>Имя</th><th>Значение</th></tr><tr><td>a</td><td>1</td></tr></tbody></table>'
    + '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">ts</ac:parameter>'
    + '<ac:plain-text-body><![CDATA[const x = 1]]></ac:plain-text-body></ac:structured-macro>'
    + '<img src="/i.png" alt="схема"/><blockquote>Цитата</blockquote><h3>Третий</h3>'
  const { markdown } = convert(xhtml, 'confluence')
  assert.match(markdown, /^# Заголовок$/m)
  assert.match(markdown, /^## Раздел$/m)
  assert.match(markdown, /^### Третий$/m)
  assert.ok(markdown.includes('[ссылкой](https://x.example/a)'))
  assert.ok(markdown.includes('**жирным**'))
  assert.match(markdown, /^- один$/m)
  assert.match(markdown, /^ {2}- вложенный$/m)
  assert.match(markdown, /^- два$/m)
  assert.ok(markdown.includes('| Имя | Значение |'))
  assert.ok(markdown.includes('| a | 1 |'))
  assert.ok(markdown.includes('```ts\nconst x = 1\n```'))
  assert.ok(markdown.includes('![схема](/i.png)'))
  assert.match(markdown, /^> Цитата$/m)
})

test('U6: неизвестный макрос сохраняет тело и считается', () => {
  const xhtml = '<ac:structured-macro ac:name="foo"><ac:rich-text-body><p>Тело макроса</p></ac:rich-text-body></ac:structured-macro>'
  const { markdown, losses } = convert(xhtml, 'confluence')
  assert.ok(markdown.includes('[макрос: foo]'))
  assert.ok(markdown.includes('Тело макроса'))
  assert.deepEqual(losses.unknownMacros, { foo: 1 })
})

test('U8: оформление вне main отбрасывается, header и aside внутри main сохраняются', () => {
  const html = '<nav>Меню</nav><main><header><h1>Статья</h1></header><p>Текст</p><aside>Заметка</aside></main><footer>Подвал</footer>'
  const { markdown, losses } = convert(html, 'html')
  assert.ok(markdown.includes('Статья') && markdown.includes('Текст') && markdown.includes('Заметка'))
  assert.ok(!markdown.includes('Меню') && !markdown.includes('Подвал'))
  assert.equal(losses.containerFallback, false)
})

test('U9: без main и article берётся body с пометкой', () => {
  const html = '<body><nav>Меню</nav><header>Шапка</header><p>Тело</p><aside>Бок</aside><footer>Низ</footer><div role="navigation">Роль</div></body>'
  const { markdown, losses } = convert(html, 'html')
  assert.ok(markdown.includes('Тело'))
  for (const word of ['Меню', 'Шапка', 'Бок', 'Низ', 'Роль']) assert.ok(!markdown.includes(word), word)
  assert.equal(losses.containerFallback, true)
})

test('U10: script, style и noscript удаляются везде', () => {
  const html = '<main><p>Текст</p><script>alert(1)</script><style>p{color:red}</style><noscript>без js</noscript></main>'
  const { markdown } = convert(html, 'html')
  assert.ok(markdown.includes('Текст'))
  for (const word of ['alert', 'color', 'без js']) assert.ok(!markdown.includes(word), word)
})

test('U10b: без main берётся article', () => {
  const { markdown, losses } = convert('<nav>Меню</nav><article><p>Статья</p></article>', 'html')
  assert.ok(markdown.includes('Статья'))
  assert.ok(!markdown.includes('Меню'))
  assert.equal(losses.containerFallback, false)
})

test('U10c: сложная ячейка таблицы сохраняет текст с пометкой', () => {
  const html = '<main><table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">Объединённая <ul><li>пункт</li></ul></td></tr></table></main>'
  const { markdown, losses } = convert(html, 'html')
  assert.ok(markdown.includes('Объединённая'))
  assert.ok(markdown.includes('пункт'))
  assert.ok(markdown.includes('[ячейка объединена]'))
  assert.equal(losses.complexCells, 1)
})
