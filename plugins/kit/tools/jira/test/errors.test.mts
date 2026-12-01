import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as errors from '../src/errors.mts'

test('технические причины безопасны и различимы', () => {
  const explain = (errors as typeof errors & { explainBrowserError?: (error: unknown) => string }).explainBrowserError
  assert.ok(explain, 'должен существовать перевод технических причин')
  const cases: [string, RegExp][] = [
    ['Timeout 3000ms exceeded', /время|ожидани|таймаут/i],
    ['element is not enabled', /недоступ|disabled/i],
    ['element is not visible', /невид|не вид/i],
    ['<div> intercepts pointer events', /перекры/i],
    ['strict mode violation: locator resolved to 2 elements', /несколько|неоднознач/i],
    ['Target page, context or browser has been closed', /закры/i],
    ['net::ERR_CONNECTION_REFUSED', /ERR_CONNECTION_REFUSED/],
    ['unexpected failure', /ошибк|сбой/i],
  ]
  for (const [message, expected] of cases) {
    const result = explain(new Error(`${message}\nвведённый секрет locator(#private)`))
    assert.match(result, expected)
    assert.doesNotMatch(result, /введённый секрет|locator\(#private\)/)
  }
})

test('содержимое локатора не подменяет причину и не попадает в диагностику', () => {
  const explain = (errors as typeof errors & { explainBrowserError: (error: unknown) => string }).explainBrowserError
  const result = explain(new Error(`locator.click: Timeout 3000ms exceeded.
Call log:
  - waiting for locator('ERR_SECRET_disabled_hidden')`))
  assert.match(result, /3000/)
  assert.doesNotMatch(result, /ERR_SECRET|недоступ|невид|скрыт/)
})
