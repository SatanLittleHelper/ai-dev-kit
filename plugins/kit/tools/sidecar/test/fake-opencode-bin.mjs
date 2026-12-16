#!/usr/bin/env node
// Управляемый фейк opencode для тестов sidecar (внешняя граница). Поведение задают переменные окружения.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const probe = String(argv.at(-1)).startsWith('Reply with the single word')
const env = process.env
if (env.FAKE_LOG) appendFileSync(env.FAKE_LOG, JSON.stringify({ argv, probe }) + '\n')
if (env.FAKE_PID_FILE && probe) writeFileSync(env.FAKE_PID_FILE, String(process.pid))
if (env.FAKE_SIGNAL_FILE) for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => appendFileSync(env.FAKE_SIGNAL_FILE, name + '\n'))

const mode = (probe ? env.FAKE_PROBE_MODE : env.FAKE_ROUND_MODE) ?? env.FAKE_MODE ?? 'ok'
const sleepMs = Number(env.FAKE_SLEEP_MS ?? 30000)
const tickMs = Number(env.FAKE_TICK_MS ?? 50)
const answer = probe ? 'ok' : (env.FAKE_TEXT ?? 'VERDICT: NO_MAJOR_ISSUES')
const emit = (event) => console.log(JSON.stringify(event))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const during = async (action) => {
  const until = Date.now() + sleepMs
  while (Date.now() < until) { action(); await sleep(tickMs) }
}
const finish = () => {
  emit({ type: 'step_start', sessionID: 'ses_fake1', part: {} })
  emit({ type: 'text', sessionID: 'ses_fake1', part: { text: answer } })
  emit({ type: 'step_finish', sessionID: 'ses_fake1', part: { tokens: { input: 5, output: 1 } } })
}

if (mode === 'exit1') {
  process.stderr.write('host unreachable\n')
  process.exitCode = 1
} else if (mode === 'adapter-error') {
  emit({ type: 'error', text: 'ECONNREFUSED' })
} else if (mode === 'blank') {
  emit({ type: 'text', part: { text: '   ' } })
} else {
  if (mode === 'signals' && env.FAKE_RELEASE_FILE) {
    // Удерживается живым, пока тест не создаст файл разрешения (запас 60 секунд на случай сбоя теста).
    const limit = Date.now() + 60_000
    while (!existsSync(env.FAKE_RELEASE_FILE) && Date.now() < limit) await sleep(20)
  } else if (mode === 'silent' || mode === 'signals') await sleep(sleepMs)
  if (mode === 'chatty') await during(() => emit({ type: 'step_start', sessionID: 'ses_fake1', part: {} }))
  if (mode === 'stderr-only') await during(() => process.stderr.write('retrying connection\n'))
  if (mode === 'partial') {
    emit({ type: 'step_start', sessionID: 'ses_fake1', part: {} })
    await during(() => process.stdout.write('x'))
    process.stdout.write('\n')
  }
  finish()
}
