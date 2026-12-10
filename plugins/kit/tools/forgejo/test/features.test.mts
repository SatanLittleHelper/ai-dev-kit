import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isFeatureOn } from '../src/features.mts'

const BASE = '.claude/dev-conventions.json'
const LOCAL = '.claude/dev-conventions.local.json'
const reader = (files: Record<string, string>) => (path: string): string => {
  if (!(path in files)) throw new Error(`ENOENT ${path}`)
  return files[path]
}
const withFlag = (value: unknown): string => JSON.stringify({ features: { forgejoPrReview: value } })

test('U1: явное true включает фичу', () => {
  assert.equal(isFeatureOn(reader({ [BASE]: withFlag(true) })), true)
})

test('U2: любое значение, кроме булева true, выключает фичу', () => {
  for (const value of [false, 'true', 1, null]) assert.equal(isFeatureOn(reader({ [BASE]: withFlag(value) })), false, String(value))
  assert.equal(isFeatureOn(reader({ [BASE]: JSON.stringify({ features: {} }) })), false)
  assert.equal(isFeatureOn(reader({ [BASE]: '{}' })), false)
})

test('U3: нечитаемый конфиг выключает фичу без падения', () => {
  assert.equal(isFeatureOn(reader({})), false)
  assert.equal(isFeatureOn(reader({ [BASE]: '{oops' })), false)
})

test('U4: личный файл побеждает общий', () => {
  assert.equal(isFeatureOn(reader({ [BASE]: withFlag(true), [LOCAL]: withFlag(false) })), false)
  assert.equal(isFeatureOn(reader({ [BASE]: '{}', [LOCAL]: withFlag(true) })), true)
})
