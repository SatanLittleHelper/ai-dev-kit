import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempRoot, toLegacy, begin, initTestRepository, reach, writeEvidence } from './support.mts'

import { run } from '../cli/run.mts'
import { recordMark } from '../../shared/activity.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))

interface Output {
  result: string
  task?: string
  current?: string | null
  reason?: string
}

function flow(cwd: string, ...args: string[]): { code: number; json: Output } {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, KIT_ACTIVITY_DIR: join(cwd, 'activity') }, encoding: 'utf8' })
  return { code: run.status ?? -1, json: JSON.parse(run.stdout) }
}

function gitRepo(): string {
  const root = tempRoot()
  execFileSync('git', ['init', '-q'], { cwd: root })
  return root
}

test('E1: полный сценарий через процесс CLI', () => {
  const root = gitRepo()

  const started = flow(root, 'start', 'A1', '--no-tracker')
  toLegacy(root, 'A1')
  const before = flow(root, 'status', '--task', 'A1')
  const skipped = flow(root, 'skip', 'spec', '--task', 'A1', '--reason', 'спека не нужна')
  const after = flow(root, 'status', '--task', 'A1')

  assert.deepEqual([started.code, before.code, skipped.code, after.code], [0, 0, 0, 0])
  assert.equal(before.json.current, 'spec')
  assert.equal(after.json.current, 'test-plan')
  assert.equal(existsSync(join(root, 'tmp', 'flow', 'A1.json')), true)
})

test('E2: запуск из вложенной папки находит то же состояние', () => {
  const root = gitRepo()
  flow(root, 'start', 'A1', '--no-tracker')
  const nested = join(root, 'docs', 'task-flow')
  mkdirSync(nested, { recursive: true })

  const response = flow(nested, 'status', '--task', 'A1')

  assert.equal(response.code, 0)
  assert.equal(response.json.task, 'A1')
  assert.equal(existsSync(join(nested, 'tmp')), false)
})

test('E3: blocked и needs-input дают ненулевые коды', () => {
  const root = gitRepo()
  flow(root, 'start', 'A1', '--no-tracker')
  flow(root, 'start', 'A2', '--no-tracker')

  const choice = flow(root, 'status')
  const refusal = flow(root, 'skip', 'spec', '--task', 'A1')

  assert.equal(choice.code, 2)
  assert.equal(choice.json.result, 'needs-input')
  assert.equal(refusal.code, 1)
  assert.equal(refusal.json.result, 'blocked')
  assert.match(refusal.json.reason ?? '', /нужна причина/)
})

test('E4: неизвестная команда', () => {
  const root = gitRepo()

  const response = flow(root, 'deploy')

  assert.equal(response.code, 1)
  assert.equal(response.json.result, 'blocked')
  for (const command of ['start', 'status', 'skip']) assert.ok(response.json.reason?.includes(command))
})

test('E5: запуск вне git-репозитория', () => {
  const response = flow(tempRoot(), 'status')

  assert.equal(response.code, 1)
  assert.match(response.json.reason ?? '', /git-репозиторий/)
})

test('start ставит метку по ключу задачи, иначе по ветке', () => {
  const marked: string[] = []
  const io = (cwd: string) => ({ cwd, out: () => {}, mark: (key: string) => { marked.push(key) } })
  run(['start', 'ABC-1', '--no-tracker'], io(gitRepo()))

  const branch = gitRepo()
  spawnSync('git', ['checkout', '-b', 'ABC-7'], { cwd: branch })
  run(['start', 'demo', '--no-tracker'], io(branch))

  assert.deepEqual(marked, ['ABC-1', 'ABC-7'])
})

test('next ставит метку, отказ команды не ставит', () => {
  const marked: string[] = []
  const io = { cwd: gitRepo(), out: () => {}, mark: (key: string) => { marked.push(key) } }
  seedRules(io.cwd)
  run(['start', 'ABC-1', '--no-tracker'], io)
  run(['next', '--task', 'ABC-1'], io)
  run(['done', 'pr', '--task', 'ABC-1'], io)
  assert.deepEqual(marked, ['ABC-1', 'ABC-1'])
})

function onBranch(): string {
  const root = tempRoot()
  initTestRepository(root)
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/ABC-7\n')
  return root
}

test('успешный done ставит метку, а сбой записи не меняет ответ', () => {
  const close = (mark: (key: string) => void) => {
    const root = onBranch()
    begin(root)
    reach(root, 'A1', 'simplify')
    let output = ''
    const code = run(['done', 'simplify', '--evidence', writeEvidence(root, 'A1', 'simplify'), '--task', 'A1'], { cwd: root, out: text => { output = text }, mark })
    return [code, JSON.parse(output).current]
  }
  const marked: string[] = []
  const ok = close(key => { marked.push(key) })
  assert.deepEqual(marked, ['ABC-7'])

  const blocked = join(tempRoot(), 'file')
  writeFileSync(blocked, '')
  const failed = close(key => recordMark({ env: { CLAUDE_CODE_SESSION_ID: 's1', KIT_ACTIVITY_DIR: blocked }, home: blocked, key, now: new Date() }))
  assert.deepEqual(failed, ok)
})

test('успешный submit ставит метку', () => {
  const root = onBranch()
  begin(root, 'A2')
  seedRules(root)
  mkdirSync(join(root, 'tmp', 'drafts'), { recursive: true })
  writeFileSync(join(root, 'tmp', 'drafts', 'a2-design.md'), '# Спецификация\n\nОписание поведения системы для проверки.')
  const marked: string[] = []
  const converged = { iter: 1, max: 3, verdict: 'NO_MAJOR_ISSUES', converged: true, blocking: 0, reportPath: 'review.md', atCap: false }
  const { runners } = stubRunners({ review: [converged] })
  const code = run(['submit', '--task', 'A2'], { cwd: root, out: () => {}, runners, mark: key => { marked.push(key) } })
  assert.equal(code, 0)
  assert.deepEqual(marked, ['ABC-7'])
})
