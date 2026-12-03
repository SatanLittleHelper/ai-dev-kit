import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { run as runRoadmap } from '../cli/run.mts'
import { finishRoadmap } from '../src/finish.mts'
import { processRunner } from '../src/git.mts'
import type { Runner } from '../src/types.mts'
import { finishRepo, git, runFlow, snapshot, snapshotWithRefs } from './support.mts'

test('I17: основа обновляется до проверки; удаляются артефакты и состояния задач; flow status не находит задачу', () => {
  const { work, origin } = finishRepo({ lagging: true, tasks: [{ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', finished: true }] })
  let seenBeforeDelete = false
  const onSummary = (): void => { seenBeforeDelete = existsSync(join(work, 'docs/rm/roadmap-state.json')) }
  const result = finishRoadmap(work, 'rm', { run: processRunner(process.env), onSummary })

  assert.equal(result.result, 'ok')
  assert.equal(result.commit, git(origin, 'rev-parse', 'trunk'))
  assert.equal(existsSync(join(work, 'docs/rm')), false)
  assert.ok(result.summary.some((row: { id: string }) => row.id === 'B1'))
  assert.equal(seenBeforeDelete, true) // сводка выдана, пока роадмап ещё на диске
  assert.equal(existsSync(join(work, 'tmp/flow/KEY-7.json')), false)
  const status = runFlow(work, ['status', '--task', 'KEY-7'])
  assert.equal(status.result, 'blocked')
  assert.match(status.reason, /не найдена/)
})

test('I18: отказы по предусловиям, ничего не удаляется', () => {
  for (const scenario of ['open-step', 'branch-without-origin-commit', 'subtree-differs', 'dirty-tree', 'foreign-file', 'untracked-file', 'staged-edit', 'head-changed-worktree-restored'] as const) {
    const repo = finishRepo({ scenario })
    const before = snapshot(repo.work)
    const result = finishRoadmap(repo.work, 'rm', { run: processRunner(process.env) })
    assert.equal(result.result, 'blocked', scenario)
    const reasons = {
      'open-step': /не закрыты шаги: B2/i,
      'branch-without-origin-commit': /HEAD не содержит коммит/,
      'subtree-differs': /поддерево.*отличается/i,
      'dirty-tree': /изменения вне роадмапа: outside\.txt/,
      'foreign-file': /foreign\.txt/,
      'untracked-file': /untracked\.txt/,
      'staged-edit': /индекс содержит подготовленные изменения/i,
      'head-changed-worktree-restored': /поддерево.*отличается/i,
    }
    assert.match(result.reason ?? '', reasons[scenario], scenario)
    assert.equal(snapshot(repo.work), before, scenario)
  }
})

test('I19: незавершённая задача блокирует очистку целиком', () => {
  const live = finishRepo({ tasks: [{ id: 'DONE', stepDir: 'docs/rm/steps/b1', finished: true }, { id: 'LIVE1', stepDir: 'docs/rm/steps/b2', finished: false }, { id: 'LIVE2', stepDir: 'docs/rm/steps/b1', finished: false }] })
  const before = snapshot(live.work)
  const forgetCalls: string[][] = []
  const spy: Runner = (command, args, options) => { if (args.includes('forget')) forgetCalls.push(args); return processRunner(process.env)(command, args, options) }
  const result = finishRoadmap(live.work, 'rm', { run: spy })
  assert.equal(result.result, 'blocked'); assert.match(JSON.stringify(result), /LIVE1/); assert.match(JSON.stringify(result), /LIVE2/) // причины из обеих папок собраны
  assert.equal(snapshot(live.work), before)
  assert.equal(forgetCalls.every(args => args.includes('--check')), true) // удаляющий forget не вызывался
  assert.equal(existsSync(join(live.work, 'tmp/flow/DONE.json')), true)

  for (const tasks of [
    [{ id: 'A', stepDir: 'docs/rm/steps/b1', finished: true }, { id: 'B', stepDir: 'docs/rm/steps/b1', finished: false }], // несколько задач в одной папке
    [{ id: 'S', stepDir: 'docs/rm/steps/b1', finished: 'skipped-pr' }], // pr пропущен — не завершена
  ] as const) {
    const repo = finishRepo({ tasks: [...tasks] })
    assert.equal((finishRoadmap(repo.work, 'rm', { run: processRunner(process.env) })).result, 'blocked')
  }
})

test('I20: прерванный finish повторяется; отсутствие локального состояния допустимо', () => {
  const repo = finishRepo({ tasks: [{ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', finished: true }] })

  const interrupted = finishRoadmap(repo.work, 'rm', { run: processRunner(process.env), hooks: { failAfter: 'first-delete' } })
  assert.equal(interrupted.result, 'blocked')
  assert.equal(existsSync(join(repo.work, 'tmp/flow/KEY-7.json')), false) // forget уже выполнен
  assert.equal(existsSync(join(repo.work, 'docs/rm')), true) // часть артефактов осталась

  const retried = finishRoadmap(repo.work, 'rm', { run: processRunner(process.env) })
  assert.equal(retried.result, 'ok')
  assert.equal(existsSync(join(repo.work, 'docs/rm')), false)

  const fresh = finishRepo({ scenario: 'partially-removed' }) // часть артефактов удалена, состояний задач нет
  assert.equal((finishRoadmap(fresh.work, 'rm', { run: processRunner(process.env) })).result, 'ok')
})

test('I17b: CLI печатает таблицу один раз, в stderr, до первого удаления; stdout — один ответ', () => {
  for (const text of [false, true]) {
    const { work } = finishRepo({ lagging: true, tasks: [{ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', finished: true }] })
    const out: string[] = []
    const err: { text: string; intact: boolean }[] = []
    const everything = ['docs/rm/roadmap-state.json', 'docs/rm/2026-12-01-rm-roadmap.md', 'docs/rm/steps/b1/2026-12-02-b1-design.md', 'docs/rm/steps/b2/2026-12-02-b2-design.md', 'tmp/flow/KEY-7.json']
    const code = runRoadmap(['finish', 'rm', ...(text ? ['--text'] : [])], { cwd: work, out: chunk => out.push(chunk), err: chunk => err.push({ text: chunk, intact: everything.every(file => existsSync(join(work, file))) }) })
    assert.equal(code, 0)
    assert.equal(err.length, 1)
    assert.equal(err[0].intact, true) // в момент вывода целы все артефакты роадмапа и состояние задачи: таблица выдана до первого удаления
    assert.match(err[0].text, /B1/)
    assert.equal(out.length, 1)
    if (!text) assert.equal(JSON.parse(out[0]).summary.some((row: { id: string }) => row.id === 'B1'), true)
    else assert.doesNotMatch(out[0], /оценка.*факт/i) // таблица не дублируется в stdout
  }
})

test('I17c: --dry-run --text выводит таблицу один раз в stdout и ничего в stderr', () => {
  const { work } = finishRepo({ tasks: [{ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', finished: true }] })
  const out: string[] = []
  const err: string[] = []
  assert.equal(runRoadmap(['finish', 'rm', '--dry-run', '--text'], { cwd: work, out: chunk => out.push(chunk), err: chunk => err.push(chunk) }), 0)
  assert.equal(err.length, 0)
  assert.equal(out.length, 1)
  assert.match(out[0], /B1/)
})

test('I21: dry-run не меняет ничего, назван использованный коммит', () => {
  const repo = finishRepo({ tasks: [{ id: 'KEY-7', stepDir: 'docs/rm/steps/b1', finished: true }], behindOrigin: true })
  const before = snapshotWithRefs(repo.work)
  const result = finishRoadmap(repo.work, 'rm', { run: processRunner(process.env), dryRun: true })
  assert.equal(result.result, 'ok')
  assert.match(result.note ?? '', /реальный запуск обновит/)
  assert.ok(result.commit)
  assert.equal(snapshotWithRefs(repo.work), before)
})

test('I22: предпросмотр показывает блокирующие файлы', () => {
  const repo = finishRepo({ scenario: 'foreign-file' })
  const result = finishRoadmap(repo.work, 'rm', { run: processRunner(process.env), dryRun: true })
  assert.equal(result.result, 'blocked')
  assert.match(JSON.stringify(result), /foreign\.txt/)
})
