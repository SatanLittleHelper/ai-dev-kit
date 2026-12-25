import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseGetArgs } from '../cli/args.mts'
import { CliError } from '../src/errors.mts'
import { CREATE, sandbox, useFakeJira } from './support.mts'

const fake = useFakeJira()
const KEY = 'ABC-42'

function issue(extra: { status?: string; assignee?: string; description?: string } = {}): void {
  fake.state.issues.push({ key: KEY, project: 'ABC', type: 'Task', summary: 'Задача', description: '', status: 'Open', ...extra })
  fake.state.transitionLayout = 'menu'
}

test('G1 U1: ключ разбирается, лишнее отклоняется', () => {
  assert.deepEqual(parseGetArgs(['ABC-1']), { key: 'ABC-1', withDescription: false, withAttachments: false, withSubtasks: false, withComments: false })
  for (const args of [[], ['no-key'], ['ABC-1', 'ABC-2'], ['ABC-1', '--dry-run']]) {
    assert.throws(() => parseGetArgs(args), CliError)
  }
})

test('G1 I1: статус и исполнитель', async () => {
  issue({ status: 'Тестирование', assignee: 'petrov' })
  const response = await sandbox(fake).run(['get', KEY])

  assert.equal(response.code, 0, response.stderr)
  assert.deepEqual(JSON.parse(response.stdout), { key: KEY, url: `${fake.url}/browse/${KEY}`, title: 'Задача', issueStatus: 'Тестирование', assignee: 'petrov' })
  assert.equal(fake.state.transitions, 0)
  assert.equal(fake.state.assignments, 0)
})

test('G1 I2: неназначенная задача — assignee null', async () => {
  issue()
  const response = await sandbox(fake).run(['get', KEY])

  assert.equal(response.code, 0, response.stderr)
  assert.deepEqual(JSON.parse(response.stdout), { key: KEY, url: `${fake.url}/browse/${KEY}`, title: 'Задача', issueStatus: 'Open', assignee: null })
})

test('G1 I3: карточка не найдена — код 3', async () => {
  const response = await sandbox(fake).run(['get', 'ABC-99'])

  assert.equal(response.code, 3, response.stderr)
  assert.match(response.stderr, /не найдена/)
  assert.match(response.stderr, /ABC-99.*404/)
  assert.equal(response.stdout, '')
})

test('G2 U1: флаг --with-description', () => {
  assert.deepEqual(parseGetArgs(['ABC-1', '--with-description']), { key: 'ABC-1', withDescription: true, withAttachments: false, withSubtasks: false, withComments: false })
})

test('G2 I1: --with-description отдаёт описание и ничего не сохраняет', async () => {
  issue({ description: 'Текст *жирный*\r\nвторая строка' })
  const response = await sandbox(fake).run(['get', KEY, '--with-description'])

  assert.equal(response.code, 0, response.stderr)
  const result = JSON.parse(response.stdout)
  assert.equal(result.description, 'Текст *жирный*\nвторая строка')
  assert.equal(result.title, 'Задача')
  assert.equal(fake.state.editSaves, 0)
})

type Attachment = NonNullable<(typeof fake.state.issues)[number]['attachments']>[number]

async function getAttachments(files: Attachment[]) {
  issue()
  fake.state.issues[0]!.attachments = files
  const box = sandbox(fake)
  const response = await box.run(['get', KEY, '--with-attachments'])
  assert.equal(response.code, 0, response.stderr)
  return { box, attachments: JSON.parse(response.stdout).attachments }
}

const png = (id: string, filename = 'shot.png'): Attachment => ({ id, filename, mimeType: 'image/png', body: `png-${id}` })

test('G3 I1: картинки скачиваются в tmp/jira/<ключ>, одинаковые имена не затирают друг друга', async () => {
  const { box, attachments } = await getAttachments([png('1'), png('2')])

  assert.deepEqual(attachments.map((file: { filename: string }) => file.filename), ['shot.png', 'shot.png'])
  assert.deepEqual(attachments.map((file: { path: string }) => file.path), [`tmp/jira/${KEY}/1-shot.png`, `tmp/jira/${KEY}/2-shot.png`])
  assert.equal(readFileSync(join(box.cwd, attachments[1].path), 'utf8'), 'png-2')
})

test('G3 I2: не-картинка перечислена без скачивания', async () => {
  const { box, attachments } = await getAttachments([{ id: '3', filename: 'app.log', mimeType: 'text/plain', body: 'log' }])

  assert.deepEqual(attachments, [{ filename: 'app.log', mimeType: 'text/plain', size: 3 }])
  assert.equal(existsSync(join(box.cwd, 'tmp', 'jira')), false)
})

test('G3 I3: имя с путём не выводит файл из папки тикета', async () => {
  const { box, attachments } = await getAttachments([png('4', '../../evil.png')])

  assert.equal(attachments[0].path, `tmp/jira/${KEY}/4-.._.._evil.png`)
  assert.deepEqual(readdirSync(join(box.cwd, 'tmp', 'jira', KEY)), ['4-.._.._evil.png'])
})

test('G3 I4: чужой адрес и ошибка скачивания помечены, остальное отдаётся', async () => {
  const { attachments } = await getAttachments([
    { ...png('5'), url: 'http://example.invalid/shot.png' },
    { ...png('6'), status: 500 },
    png('7'),
  ])

  assert.equal(attachments[0].path, undefined)
  assert.match(attachments[0].error, /чужой адрес/)
  assert.equal(attachments[1].path, undefined)
  assert.match(attachments[1].error, /HTTP 500/)
  assert.equal(attachments[2].path, `tmp/jira/${KEY}/7-shot.png`)
})

test('G4 U1: флаг --with-subtasks', () => {
  assert.deepEqual(parseGetArgs(['ABC-1', '--with-subtasks']), { key: 'ABC-1', withDescription: false, withAttachments: false, withSubtasks: true, withComments: false })
})

test('G4 I1: --with-subtasks отдаёт подзадачи родителя', async () => {
  issue()
  const child = { project: 'ABC', type: 'Подзадача', description: '', parent: KEY }
  fake.state.issues.push({ ...child, key: 'ABC-43', summary: 'Первая', status: 'Open' }, { ...child, key: 'ABC-44', summary: 'Вторая', status: 'Закрыта' })
  const response = await sandbox(fake).run(['get', KEY, '--with-subtasks'])

  assert.equal(response.code, 0, response.stderr)
  assert.deepEqual(JSON.parse(response.stdout).subtasks, [
    { key: 'ABC-43', title: 'Первая', issueStatus: 'Open', issueType: 'Подзадача' },
    { key: 'ABC-44', title: 'Вторая', issueStatus: 'Закрыта', issueType: 'Подзадача' },
  ])
})

test('G4 I2: без подзадач — пустой список', async () => {
  issue()
  const response = await sandbox(fake).run(['get', KEY, '--with-subtasks'])

  assert.equal(response.code, 0, response.stderr)
  assert.deepEqual(JSON.parse(response.stdout).subtasks, [])
})

test('G5 U1: флаг --with-comments', () => {
  assert.deepEqual(parseGetArgs(['ABC-1', '--with-comments']), { key: 'ABC-1', withDescription: false, withAttachments: false, withSubtasks: false, withComments: true })
})

async function getComments(comments?: string[], total?: number) {
  issue()
  Object.assign(fake.state.issues[0]!, { comments, commentsTotal: total })
  const response = await sandbox(fake).run(['get', KEY, '--with-comments'])
  assert.equal(response.code, 0, response.stderr)
  assert.equal(fake.state.commentSaves, 0)
  return JSON.parse(response.stdout)
}

test('G5 I1: --with-comments отдаёт комментарии исходной разметкой', async () => {
  const result = await getComments(['Первый *жирный*\r\nстрока', 'Второй'])

  assert.deepEqual(result.comments, [
    { author: 'petrov', created: '2026-01-01T10:00:00.000+0300', body: 'Первый *жирный*\nстрока' },
    { author: 'petrov', created: '2026-01-01T10:00:00.000+0300', body: 'Второй' },
  ])
  assert.equal(result.commentsTruncated, undefined)
})

test('G5 I2: без комментариев — пустой список', async () => {
  assert.deepEqual((await getComments()).comments, [])
})

test('G5 I3: Jira отдала не все комментарии — есть пометка', async () => {
  assert.equal((await getComments(['Первый'], 5)).commentsTruncated, true)
})

const existing = () => { fake.state.issues.push({ key: KEY, project: 'ABC', type: 'Task', summary: 'Задача', description: '', status: 'Open' }) }
const commands: { name: string; args: string[]; prepare(): void }[] = [
  { name: 'get', args: ['get', KEY], prepare: () => { existing(); fake.state.transitionLayout = 'menu' } },
  { name: 'comment', args: ['comment', KEY, '--body-file', 'b.txt'], prepare: existing },
  { name: 'edit', args: ['edit', KEY, '--title-file', 't.txt', '--no-dry-run'], prepare: existing },
  {
    name: 'transition',
    args: ['transition', KEY, '--to', 'review', '--no-dry-run'],
    prepare: () => {
      existing()
      fake.state.transitionLayout = 'menu'
      fake.state.transitionOptions = [{ label: 'На ревью', destination: 'Ревью' }]
    },
  },
  { name: 'create', args: [...CREATE, '--type', 'Task'], prepare: () => {} },
]

for (const { name, args, prepare } of commands) {
  test(`${name} ставит метку, а сбой хранилища не меняет результат`, async () => {
    const target = sandbox(fake)
    prepare()
    const ok = await target.run(args, { CLAUDE_CODE_SESSION_ID: 's1' })
    assert.equal(ok.code, 0, ok.stderr)
    assert.equal(existsSync(join(target.activity, 'claude-s1.jsonl')), true)

    fake.reset()
    prepare()
    const blocked = join(target.cwd, 'file')
    writeFileSync(blocked, '')
    const failed = await target.run(args, { CLAUDE_CODE_SESSION_ID: 's1', KIT_ACTIVITY_DIR: blocked })
    assert.deepEqual([failed.code, failed.stdout], [ok.code, ok.stdout])
  })
}
