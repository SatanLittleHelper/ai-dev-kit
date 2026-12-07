import assert from 'node:assert/strict'
export { test } from 'node:test'

export const expect = (actual: unknown) => ({ toBe: (expected: unknown) => assert.equal(actual, expected) })
