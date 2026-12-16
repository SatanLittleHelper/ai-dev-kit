import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { parseWaitOutcome } from '../src/runners.mts'
import { submitDraft } from '../src/submit.mts'
import { waitForDecision } from '../src/wait.mts'
import { stallInstruction } from '../../sidecar/src/stall.mts'
import { seedRules } from './rules-support.mts'
import { stubRunners } from './runners-support.mts'
import { begin, tempRoot } from './support.mts'

const NOW = new Date(2026, 11, 16)

test('I11: flow wait передаёт инструкцию о простое, без stall ответ прежний', () => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, '# Спека\n\nОписание поведения команды wait на русском языке.')
  const { runners } = stubRunners({})
  runners.review.start = () => 'job-1'
  const stalled = JSON.stringify({ result: 'pending', id: 'job-1', stall: { silentMin: 12, thresholdMin: 10, pid: 1, agentPid: 2 }, instruction: stallInstruction(12) })
  runners.review.wait = () => parseWaitOutcome(stalled)
  assert.equal((submitDraft({ root, cwd: root, id: 'A2', runners, now: NOW }) as { result: string }).result, 'pending')

  const response = waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now: NOW }) as { result: string; backgroundReview?: boolean; instruction?: string }

  assert.equal(response.result, 'pending')
  assert.equal(response.backgroundReview, true)
  for (const part of [/Сообщите пользователю/, /молчит 12 мин/, /ждать \(круг остановит общий дедлайн\)/, /только после согласия пользователя/, /которые вы запустили/, /reset/, /--profile codex/]) {
    assert.match(response.instruction ?? '', part)
  }

  runners.review.wait = () => parseWaitOutcome(JSON.stringify({ result: 'pending', id: 'job-1' }))
  const plain = waitForDecision({ root, id: 'A2', timeoutMs: 0, runners, now: NOW }) as { instruction?: string }
  assert.equal(plain.instruction, 'Автоматическое ревью выполняется. Повторите flow wait.')
})
