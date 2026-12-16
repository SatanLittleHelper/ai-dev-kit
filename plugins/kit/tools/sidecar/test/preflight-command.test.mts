import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fakeLog } from './fake-opencode.mts'
import { opencodeRepo, sidecar } from './repo-support.mts'

test('I6: роль и профиль ручной команды выбираются как у круга', (t) => {
  const repo = opencodeRepo(t)
  writeFileSync(join(repo.cwd, '.claude', 'dev-conventions.json'), JSON.stringify({ sidecar: {
    profiles: { a: { agent: 'opencode', model: 'p/m1' }, b: { agent: 'opencode', model: 'p/m2' } },
    review: { profile: 'a' }, implement: { profile: 'b' },
  } }))
  const modelOf = () => { const argv = fakeLog(repo.log).at(-1)!.argv; return argv[argv.indexOf('--model') + 1] }
  const profileOf = (args: string[]) => JSON.parse(sidecar(repo, ['preflight', ...args]).stdout).profile

  assert.equal(profileOf([]), 'a')
  assert.equal(modelOf(), 'p/m1')
  assert.equal(profileOf(['--role', 'implement']), 'b')
  assert.equal(modelOf(), 'p/m2')
  assert.equal(profileOf(['--profile', 'b']), 'b')
  assert.equal(fakeLog(repo.log).length, 3, 'кэш игнорируется: проба каждый раз')
})

test('I7: ручная команда во всех четырёх исходах, JSON и --text', (t) => {
  const repo = opencodeRepo(t)
  const codex = { SIDECAR_BIN_CODEX: process.execPath }

  const ok = sidecar(repo, ['preflight'])
  assert.equal(ok.status, 0, ok.stderr)
  const body = JSON.parse(ok.stdout)
  assert.deepEqual([body.ok, body.profile, body.agent, body.model], [true, 'oc', 'opencode', 'p/m'])
  assert.equal(typeof body.elapsedMs, 'number')
  sidecar(repo, ['preflight'])
  assert.equal(fakeLog(repo.log).filter((entry) => entry.probe).length, 2, 'кэш игнорируется')

  const skipped = sidecar(repo, ['preflight', '--profile=codex'], codex)
  assert.equal(skipped.status, 0, skipped.stderr)
  assert.deepEqual(JSON.parse(skipped.stdout), { ok: true, skipped: true, reason: 'agent-not-opencode' })

  const failed = sidecar(repo, ['preflight'], { FAKE_MODE: 'exit1' })
  assert.equal(failed.status, 2)
  const envelope = JSON.parse(failed.stdout)
  assert.equal(envelope.ok, false)
  assert.ok(envelope.error && envelope.hint)

  writeFileSync(join(repo.cwd, '.claude', 'dev-conventions.json'), '{}')
  const choice = sidecar(repo, ['preflight'])
  assert.equal(choice.status, 0, choice.stderr)
  assert.equal(JSON.parse(choice.stdout).needs_choice, true)

  // --text: одна строка с тем же смыслом; ошибка только в stderr.
  writeFileSync(join(repo.cwd, '.claude', 'dev-conventions.json'), JSON.stringify({ sidecar: { profile: 'oc', profiles: { oc: { agent: 'opencode', model: 'p/m' } } } }))
  const textOk = sidecar(repo, ['preflight', '--text'])
  assert.equal(textOk.status, 0, textOk.stderr)
  assert.match(textOk.stdout, /^opencode: профиль oc, модель p\/m отвечает \(\d+ мс\)\n$/)
  const textSkipped = sidecar(repo, ['preflight', '--profile=codex', '--text'], codex)
  assert.match(textSkipped.stdout, /^проба не нужна: агент профиля не opencode\n$/)
  const textFailed = sidecar(repo, ['preflight', '--text'], { FAKE_MODE: 'exit1' })
  assert.equal(textFailed.status, 2)
  assert.equal(textFailed.stdout, '')
  // Ошибка — одна строка на stderr с причиной и подсказкой; stderr агента пробы в неё включён, а не пересылается отдельно.
  assert.match(textFailed.stderr, /^sidecar: профиль «oc» \(opencode\) недоступен: .*; hint: .*\n$/)
  assert.equal(textFailed.stderr.trimEnd().split('\n').length, 1)
  writeFileSync(join(repo.cwd, '.claude', 'dev-conventions.json'), '{}')
  const textChoice = sidecar(repo, ['preflight', '--text'])
  assert.match(textChoice.stdout, /^профиль не выбран \(кандидаты: .*\); повторите с --profile=<имя>\n$/)
})
