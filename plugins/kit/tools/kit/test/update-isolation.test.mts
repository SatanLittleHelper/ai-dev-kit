import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { systemRunner } from '../src/update.mts'

// Реальный изолятор ОС против unit-тестов с fakeRunner: профиль sandbox-exec.
// Linux-ветка (bwrap) проверяется вручную на local-test — bwrap нет в CI-средах macOS.
describe('systemRunner: изоляция readOnly на macOS (sandbox-exec)', () => {
  test('ISO-1: запись запрещена, чтение и запуск остаются доступны', {
    skip: process.platform === 'darwin' ? false : 'нужен sandbox-exec',
  }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'kit-isolation-'))
    try {
      const marker = join(dir, 'marker')
      const w = systemRunner.run('/bin/sh', ['-c', `touch ${marker}`], dir, { readOnly: true, timeout: 10_000 })
      assert.notEqual(w.code, 0, `запись под readOnly не отклонена: ${JSON.stringify(w)}`)
      assert.equal(existsSync(marker), false, 'файл-маркер создан вопреки readOnly')
      const r = systemRunner.run('/bin/sh', ['-c', 'echo ok'], dir, { readOnly: true, timeout: 10_000 })
      assert.equal(r.code, 0, r.stderr)
      assert.equal(r.stdout.trim(), 'ok')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
