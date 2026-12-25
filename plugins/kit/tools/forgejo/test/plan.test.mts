import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../cli/run.mts'
import { codeAround, conflictFilesOf, parseWorkflow } from '../src/plan.mts'
import { fakeProvider } from './fake.mts'
import type { FakeData } from './fake.mts'
import { comment, pull, review, thread } from './helpers.mts'

const SOURCE = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].join('\n')

interface GitCall { args: string[] }

function harness(data: Partial<FakeData> = {}, files: Record<string, string> = {}, git?: (args: string[]) => { code: number; stdout: string }, dirs: Record<string, string[]> = {}) {
  const fake = fakeProvider({ me: 'me', pulls: [pull({ number: 42, author: 'me' })], ...data })
  const out: string[] = []
  const err: string[] = []
  const written: Record<string, string> = {}
  const calls: GitCall[] = []
  const io = {
    env: (name: string) => (name === 'FORGEJO_TOKEN' ? 'SECRET' : undefined),
    remoteUrl: () => 'git@git.example.org:team/app.git',
    readFile: (path: string) => {
      if (!(path in files)) throw new Error(`ENOENT ${path}`)
      return files[path]
    },
    writeFile: (path: string, text: string) => { written[path] = text },
    git: git ? (args: string[]) => { calls.push({ args }); return git(args) } : undefined,
    listDir: (path: string) => {
      if (!(path in dirs)) throw new Error('ENOENT')
      return dirs[path]
    },
    out: (text: string) => { out.push(text) },
    err: (text: string) => { err.push(text) },
    createProvider: () => fake,
  }
  return { out, err, written, calls, exec: (...argv: string[]) => run(argv, io) }
}

const inline = thread({ id: '11:src/a.ts:4', path: 'src/a.ts', line: 4, commitSha: 'h2', comments: [comment({ reviewId: '11', path: 'src/a.ts', line: 4, commitSha: 'h2', body: 'Тут null' })] })
const withThread = { threads: { 42: { threads: [inline], general: [comment({ id: 'g1', author: 'carol', body: 'Когда будет готово?', createdAt: '2026-10-02T10:00:00Z' })] } } }

test('codeAround берёт по две строки вокруг и помечает целевую', () => {
  const around = codeAround(SOURCE, 4)
  assert.deepEqual([around?.from, around?.to], [2, 6])
  assert.deepEqual(around?.lines.filter(line => line.target).map(line => line.text), ['d'])
  assert.equal(codeAround(SOURCE, 1)?.from, 1)
  assert.equal(codeAround(SOURCE, 99), null)
})

test('parseWorkflow достаёт jobs и команды run (строка и блок)', () => {
  const text = ['name: ci', 'on: [push]', 'jobs:', '  lint:', '    steps:', '      - run: npm run lint', '  test:', '    steps:', '      - name: tests', '        run: |', '          npm ci', '          npm test', '  # комментарий', 'other: 1'].join('\n')
  assert.deepEqual(parseWorkflow('ci.yml', text).jobs, [{ name: 'lint', run: ['npm run lint'] }, { name: 'test', run: ['npm ci\nnpm test'] }])
})

test('conflictFilesOf читает имена файлов после oid дерева', () => {
  assert.deepEqual(conflictFilesOf('abc123\n\nsrc/a.ts\nsrc/b.ts\n\nAuto-merging src/a.ts\nCONFLICT (content): ...'), ['src/a.ts', 'src/b.ts'])
})

test('pr context: замечания с кодом вокруг, ветка рабочего дерева и общий комментарий', async () => {
  const h = harness(withThread, { 'src/a.ts': SOURCE }, args => (args[0] === 'branch' ? { code: 0, stdout: 'feature\n' } : { code: 0, stdout: '' }))
  assert.equal(await h.exec('pr', 'context', '42'), 0)
  const context = JSON.parse(h.out.join('\n'))
  assert.deepEqual(context.branch, { current: 'feature', matches: true })
  const [first, second] = context.items
  assert.deepEqual([first.kind, first.code.from, first.code.to, first.fileDeleted], ['thread', 2, 6, false])
  assert.deepEqual([second.kind, second.code, second.contextOnly], ['issue', null, true])
  assert.equal(first.contextOnly, false)
  assert.equal(context.conflict, null)
})

test('pr context: удалённый файл помечается, упавший CI тянет команды из workflow, конфликт — файлы', async () => {
  const data: Partial<FakeData> = { ...withThread, pulls: [pull({ number: 42, author: 'me', conflicted: true })], ci: { h2: { state: 'failure', failed: ['lint'] } } }
  const git = (args: string[]) => {
    if (args[0] === 'merge-tree') return { code: 1, stdout: 'tree1\n\nsrc/a.ts\n\nAUTO' }
    if (args[0] === 'show') return { code: 0, stdout: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> origin/main' }
    return { code: 0, stdout: 'feature\n' }
  }
  const h = harness(data, { '.forgejo/workflows/ci.yml': 'jobs:\n  lint:\n    steps:\n      - run: npm run lint\n' }, git, { '.forgejo/workflows': ['ci.yml'] })
  assert.equal(await h.exec('pr', 'context', '42'), 0)
  const context = JSON.parse(h.out.join('\n'))
  assert.equal(context.items[0].fileDeleted, true)
  assert.deepEqual(context.ci.workflows, [{ file: '.forgejo/workflows/ci.yml', jobs: [{ name: 'lint', run: ['npm run lint'] }] }])
  assert.deepEqual(context.conflict.files.map((file: { path: string }) => file.path), ['src/a.ts'])
  assert.match(context.conflict.files[0].preview, /<<<<<<< HEAD/)
})

const ASSESSMENTS = [
  { id: '11/c1', class: 'valid', change: 'проверка на null', fix: '- a\n+ b', why: 'src/a.ts:4 без проверки', reply: 'Исправлено' },
]

test('pr plan: построчное замечание в работе, общий комментарий — отдельная секция без оценки и ответа', async () => {
  const h = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify(ASSESSMENTS) })
  assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json', '--out', '/tmp/p.md'), 0)
  const plan = h.written['/tmp/p.md']
  assert.match(plan, /^# PR #42 · 1 замечаний · контекст: 1\nПравим код: 1 · Только ответ: 0 · Ничего не меняем: 0\n/)
  assert.match(plan, /\| 1 \| src\/a\.ts:4 \| @alice \| valid \| проверка на null \|/)
  assert.ok(plan.indexOf('## Правим код (1)') < plan.indexOf('## Контекст ревью (1)'))
  assert.match(plan, /### 1 · src\/a\.ts:4 · @alice · `valid`\n\n> alice: Тут null/)
  assert.match(plan, /Код сейчас \(`src\/a\.ts:2-6`\):\n```ts\n {2}b\n {2}c\n→ d/)
  assert.match(plan, /## Контекст ревью \(1\)[\s\S]*### общий комментарий · @carol\n\n> Когда будет готово\?\n\n_Только контекст/)
  assert.doesNotMatch(plan.split('## Контекст ревью')[1], /\*\*Ответ:\*\*/)
  assert.deepEqual(JSON.parse(h.out.join('\n')).written, '/tmp/p.md')
})

test('pr plan без --out печатает план в JSON', async () => {
  const h = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify(ASSESSMENTS) })
  assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json'), 0)
  assert.match(JSON.parse(h.out.join('\n')).plan, /Правим код/)
})

test('pr plan: пропущенное замечание, неизвестный класс, оценка общего комментария и конфликт без resolution — код 2', async () => {
  const data: Partial<FakeData> = { ...withThread, pulls: [pull({ number: 42, author: 'me', conflicted: true })] }
  const bad = [{ id: 'ghost', class: 'valid' }, { id: 'issue/g1', class: 'question', change: 'ответить', why: 'вопрос', reply: 'Завтра' }]
  const h = harness(data, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify(bad) })
  assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json'), 2)
  const message = h.err.join('\n')
  assert.match(message, /нет оценки для 11\/c1/)
  assert.match(message, /нет оценки для conflict/)
  assert.match(message, /неизвестный id ghost/)
  assert.match(message, /issue\/g1: общий комментарий оценивать не нужно/)
  const wrongClass = [{ id: '11/c1', class: 'bogus', change: 'x', why: 'y', reply: 'z' }, { id: 'conflict', class: 'valid', resolution: 'наша' }]
  const h2 = harness(data, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify(wrongClass) })
  assert.equal(await h2.exec('pr', 'plan', '42', '--file', 'a.json'), 2)
  assert.match(h2.err.join('\n'), /класс «bogus»/)
})

test('pr plan: valid без fix отклоняется, fixed: true разрешает «Правка: не требуется»', async () => {
  const noFix = [{ ...ASSESSMENTS[0], fix: undefined }]
  const h1 = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify(noFix) })
  assert.equal(await h1.exec('pr', 'plan', '42', '--file', 'a.json'), 2)
  const fixed = [{ ...ASSESSMENTS[0], fix: undefined, fixed: true }]
  const h2 = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify(fixed) })
  assert.equal(await h2.exec('pr', 'plan', '42', '--file', 'a.json', '--out', '/tmp/q.md'), 0)
  assert.match(h2.written['/tmp/q.md'], /\*\*Правка:\*\* не требуется/)
  assert.match(h2.written['/tmp/q.md'], /Только ответ: 1/)
})

const todo = (how: string | undefined, fix: string | undefined = '+ // TODO(pr-42): вынести') =>
  ({ ...ASSESSMENTS[0], class: 'todo', how, fix })

test('pr plan: todo без how или fix отклоняется', async () => {
  for (const [bad, message] of [[todo(undefined), /нужно поле how \(now\|pr\|code\)/], [todo('later'), /нужно поле how/], [todo('pr', ''), /для todo нужно поле fix/]] as const) {
    const h = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify([bad]) })
    assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json'), 2)
    assert.match(h.err.join('\n'), message)
  }
})

test('pr plan: todo с how now и code идут в «Правим код», pr — в «Отдельным PR»', async () => {
  for (const how of ['now', 'code']) {
    const h = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify([todo(how)]) })
    assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json', '--out', '/tmp/t.md'), 0)
    assert.match(h.written['/tmp/t.md'], /Правим код: 1 · Только ответ: 0/)
    assert.match(h.written['/tmp/t.md'], /## Правим код \(1\)/)
    assert.doesNotMatch(h.written['/tmp/t.md'], /Отдельным PR/)
  }
  const h = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify([todo('pr')]) })
  assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json', '--out', '/tmp/s.md'), 0)
  const plan = h.written['/tmp/s.md']
  assert.match(plan, /Правим код: 0 · Отдельным PR: 1 · Только ответ: 0/)
  assert.match(plan, /## Отдельным PR \(1\)[\s\S]*\*\*Правка:\*\*\n```diff/)
})

const planWith = async (assessment: object) => {
  const h = harness(withThread, { 'src/a.ts': SOURCE, 'a.json': JSON.stringify([assessment]) })
  assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json', '--out', '/tmp/f.md'), 0)
  return h.written['/tmp/f.md']
}

test('pr plan: правка подсвечивается по содержимому — diff, код на языке файла или markdown агента', async () => {
  const cases: Array<[object, string]> = [
    [{ ...ASSESSMENTS[0], fix: '-const a = 1\n+const a = 2' }, '```diff\n-const a = 1\n+const a = 2\n```'],
    [{ ...ASSESSMENTS[0], fix: '// a.ts\nconst a = 2' }, '```ts\n// a.ts\nconst a = 2\n```'],
    [{ ...ASSESSMENTS[0], fix: '```html\n<a></a>\n```\nи тест' }, '```html\n<a></a>\n```\nи тест'],
    [todo('pr', '- вынести helper\n- добавить тест'), '- вынести helper\n- добавить тест'],
  ]
  for (const [assessment, expected] of cases) {
    const plan = await planWith(assessment)
    assert.ok(plan.includes(`**Правка:**\n${expected}\n\n**Почему:**`), plan)
  }
})

test('pr plan: CI и конфликт получают свои карточки без «Ответ»', async () => {
  const data: Partial<FakeData> = { pulls: [pull({ number: 42, author: 'me', conflicted: true })], ci: { h2: { state: 'failure', failed: ['lint'] } } }
  const git = (args: string[]) => (args[0] === 'merge-tree' ? { code: 1, stdout: 'tree1\n\nsrc/a.ts\n' } : args[0] === 'show' ? { code: 0, stdout: 'x' } : { code: 0, stdout: 'feature' })
  const good = [{ id: 'conflict', class: 'valid', resolution: 'оставить ours' }, { id: 'ci:lint', class: 'flaky', change: 'перезапустить', why: 'на base падает так же', failed: 'npm run lint: таймаут' }]
  const h = harness(data, { 'a.json': JSON.stringify(good) }, git)
  assert.equal(await h.exec('pr', 'plan', '42', '--file', 'a.json', '--out', '/tmp/c.md'), 0)
  const plan = h.written['/tmp/c.md']
  assert.match(plan, /^# PR #42 · 0 замечаний · 1 CI · конфликт\nПравим код: 1 · Только ответ: 0 · Ничего не меняем: 1/)
  assert.ok(plan.indexOf('## Конфликт (1)') < plan.indexOf('## CI (1)'))
  assert.match(plan, /### Конфликт · feature ← main/)
  assert.match(plan, /### CI · lint · `flaky`\n\n\*\*Что упало:\*\* npm run lint: таймаут\n\n\*\*Правка:\*\* перезапустить CI/)
  assert.doesNotMatch(plan.split('## CI')[1], /Ответ/)
})

test('pr next: ждём ревью — ссылка последней строкой и предупреждение о незапушенных правках', async () => {
  const h = harness({ pulls: [pull({ number: 42, author: 'me', title: 'Моя правка' })] }, {}, args => (args[0] === 'status' ? { code: 0, stdout: ' M a.ts\n' } : { code: 0, stdout: '' }))
  assert.equal(await h.exec('pr', 'next', '42'), 0)
  const next = JSON.parse(h.out.join('\n'))
  assert.equal(next.status, 'ждём ревью')
  assert.equal(next.advice, 'copy-link')
  assert.deepEqual(next.say, ['Ревьюеры пока не видят правки: они не запушены'])
  assert.equal(next.link, '[#42 Моя правка](https://git.example.org/team/app/pulls/1)')
  assert.deepEqual(next.local, { dirty: true, unpushed: 0 })
})

test('pr next: открытые диалоги перечисляются, на одобренном PR совет — закрыть диалоги', async () => {
  const open = thread({ id: 't', path: 'src/a.ts', line: 9, comments: [comment({ path: 'src/a.ts', line: 9, author: 'alice' }), comment({ id: 'c2', author: 'me', createdAt: '2026-10-02T10:00:00Z' })] })
  const h = harness({ pulls: [pull({ number: 42, author: 'me' })], reviews: { 42: [review({ author: 'alice', state: 'approved' })] }, threads: { 42: { threads: [open], general: [] } } })
  assert.equal(await h.exec('pr', 'next', '42'), 0)
  const next = JSON.parse(h.out.join('\n'))
  assert.equal(next.status, 'закройте диалоги')
  assert.equal(next.advice, 'close-dialogs')
  assert.match(next.say[0], /закрыть все диалоги вручную .*: 1 шт\./)
  assert.equal(next.say[1], 'src/a.ts:9 — @me')
  assert.ok(next.link)
})

test('pr next: после замечаний остаётся «продолжить разбор»', async () => {
  const h = harness(withThread)
  assert.equal(await h.exec('pr', 'next', '42'), 0)
  const next = JSON.parse(h.out.join('\n'))
  assert.deepEqual([next.status, next.advice], ['есть замечания', 'continue-review'])
  assert.equal(next.unresolved.length, 1)
  assert.ok(next.link, 'при открытых диалогах ссылка на PR выводится')
})

test('pr overview: чужой PR — описание, файлы, ревью и обсуждение без рекомендаций', async () => {
  const h = harness({
    pulls: [pull({ number: 42, author: 'bob', title: 'Фича', body: 'Описание PR', headRef: 'feat', conflicted: true })],
    files: { 42: ['a.ts', 'b.ts'] },
    reviews: { 42: [review({ author: 'alice', state: 'changes', body: 'Нужны правки\nвторая строка' })] },
    threads: { 42: { threads: [inline], general: [] } },
  })
  assert.equal(await h.exec('pr', 'overview', '42'), 0)
  const text = h.out.join('\n')
  assert.match(text, /^\[#1 Заголовок\]|^\[#42 Фича\]/)
  assert.match(text, /\*\*Состояние:\*\* открыт · конфликт · CI — none/)
  assert.match(text, /\*\*Описание:\*\* Описание PR/)
  assert.match(text, /\*\*Файлы \(2\):\*\*\n- a\.ts\n- b\.ts/)
  assert.match(text, /- alice — changes 🔴: Нужны правки/)
  assert.match(text, /- src\/a\.ts:4 — alice: Тут null/)
})
