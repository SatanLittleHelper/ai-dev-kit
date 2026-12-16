import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { defaultRunners } from '../src/runners.mts'
import { submitDraft } from '../src/submit.mts'
import { seedRules } from './rules-support.mts'
import { begin, expectBlocked, readStateFile, tempRoot } from './support.mts'

const NOW = new Date(2026, 11, 16)

test('I8: сбой пробы из flow submit — как недоступность ревью, без решения и показа', (t) => {
  const root = tempRoot()
  begin(root, 'A2')
  seedRules(root)
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, '.claude', 'dev-conventions.json'), JSON.stringify({ sidecar: { profile: 'oc', profiles: { oc: { agent: 'opencode', model: 'p/m' } } } }))
  const bin = join(root, 'opencode-down.mjs')
  writeFileSync(bin, '#!/usr/bin/env node\nprocess.stderr.write("host down\\n")\nprocess.exit(1)\n')
  chmodSync(bin, 0o755)
  const previous = process.env.SIDECAR_BIN_OPENCODE
  process.env.SIDECAR_BIN_OPENCODE = bin
  t.after(() => { if (previous === undefined) delete process.env.SIDECAR_BIN_OPENCODE; else process.env.SIDECAR_BIN_OPENCODE = previous })
  const draft = join(root, 'tmp', 'drafts', 'a2-design.md')
  mkdirSync(dirname(draft), { recursive: true })
  writeFileSync(draft, '# Спека\n\nОписание поведения команды submit на русском языке.')

  const response = expectBlocked(submitDraft({ root, cwd: root, id: 'A2', runners: defaultRunners, now: NOW }))

  assert.match(response.reason, /Ревью через сайдкар недоступно/)
  assert.match(response.reason, /--profile codex/)
  const state = readStateFile(root, 'A2')
  assert.equal(state.session, undefined, 'показ в Plannotator не открыт')
  assert.equal(state.stages.find((stage) => stage.name === 'spec')?.status, 'pending')
})
