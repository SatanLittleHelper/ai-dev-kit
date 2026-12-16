import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { errorEnvelope, SidecarError } from '../src/common.mts'
import { runBackend } from '../src/runner.mts'
import { opencodeRepo, sidecar } from './repo-support.mts'
import { tmp } from './helpers.mts'

const dir = tmp('sidecar-contract-')
const paths = { prompt: join(dir, 'p.md'), report: join(dir, 'r.md'), stdout: join(dir, 's.jsonl'), settings: join(dir, 'settings.json') }
const base = { cwd: dir, timeoutMs: 20_000, session: null, mode: 'read' as const, model: 'p/m', effort: 'medium', extra: {}, paths, prompt: 'x' }
const envelopeOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (e: unknown) => e)
  assert.ok(error instanceof SidecarError, String(error))
  const { body, exitCode } = errorEnvelope(error)
  return { body: JSON.parse(body), exitCode }
}

test('U26: конверт, коды и тексты существующих ошибок прежние', async (t) => {
  const repo = opencodeRepo(t)

  // Общий дедлайн: код 124 и дословный текст.
  process.env.SIDECAR_BIN_OPENCODE = repo.env.SIDECAR_BIN_OPENCODE
  process.env.FAKE_MODE = 'silent'
  const deadline = await envelopeOf(runBackend({ ...base, backendId: 'opencode', timeoutMs: 300 }))
  assert.equal(deadline.exitCode, 124)
  assert.match(deadline.body.error, /^sidecar «opencode» timed out after \d+s \(override with --timeout=<minutes>\)$/)

  // Ненулевой код агента.
  process.env.FAKE_MODE = 'exit1'
  const exited = await envelopeOf(runBackend({ ...base, backendId: 'opencode' }))
  assert.equal(exited.exitCode, 1)
  assert.match(exited.body.error, /^sidecar «opencode» exited with code 1 \(check .*\)$/)
  assert.equal(exited.body.ok, false)
  delete process.env.FAKE_MODE

  // Бинарь не найден.
  process.env.SIDECAR_BIN_CLAUDE = join(dir, 'missing')
  const missing = await envelopeOf(runBackend({ ...base, backendId: 'claude' }))
  assert.equal(missing.exitCode, 1)
  assert.equal(missing.body.error, 'sidecar agent «claude»: бинарь не найден')
  assert.ok(missing.body.hint)

  // Ошибка конфигурации профиля, через диспетчер.
  const config = sidecar(repo, ['review', 'next', repo.doc, '--profile=nope'])
  assert.equal(config.status, 1)
  assert.match(JSON.parse(config.stdout).error, /^unknown profile "nope"/)

  // Мёртвое задание и отсутствующее задание.
  const jobDir = join(repo.cwd, '.doc-review', 'x')
  mkdirSync(jobDir, { recursive: true })
  const wait = sidecar(repo, ['review', 'wait', repo.doc, '--timeout=0'])
  assert.deepEqual([wait.status, JSON.parse(wait.stdout)], [1, { ok: false, error: 'review job not found' }])
  writeFileSync(join(jobDir, 'active-job.json'), JSON.stringify({ id: '11111111-1111-1111-1111-111111111111', hash: 'h', pid: 2 ** 22 }))
  const dead = sidecar(repo, ['review', 'wait', repo.doc, '--timeout=0'])
  assert.deepEqual([dead.status, JSON.parse(dead.stdout)], [1, { ok: false, error: 'review process exited without a result' }])
})
