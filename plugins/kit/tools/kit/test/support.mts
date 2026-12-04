import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validate } from '../src/validate.mts'
import type { Report } from '../src/types.mts'
import { addClaudeGhost, makeRepo, removeClaudeGhost } from './fixtures.mts'

export function expectParity(r: Report): void {
  assert.equal(r.code, 0, `ожидался паритет, отчёт: ${JSON.stringify(r)}`)
  assert.deepEqual(r.findings, [])
  assert.equal(r.ok, true)
}

export function expectDrift(r: Report, check: string, channel: string | undefined, re: RegExp): void {
  assert.equal(r.code, 1, `ожидался код 1, отчёт: ${JSON.stringify(r)}`)
  const f = r.findings.find(x => x.check === check)
  assert.ok(f, `нет находки ${check} в ${JSON.stringify(r.findings)}`)
  if (channel !== undefined) assert.equal(f.channel, channel)
  assert.match(`${f.message} ${f.expected ?? ''} ${f.actual ?? ''}`, re, 'диагностика находки не конкретна')
}

// Двухшаговый контроль R2 (преамбула тест-плана): сломанная схема + дрейф канала
// → код 2 и только диагностика схемы; починили схему → дрейф виден (код 1, ровно
// одна находка parity-claude); убрали дрейф → код 0.
// opts.re — обязательная подстрока в сообщениях находок схемы (конкретная причина
// по карточке); opts.all — каждый regex обязан совпасть с какой-либо находкой
// (несколько subjects в одном кейсе, U22); opts.count — точное число находок схемы.
export function schemaCase(name: string, breakIt: (root: string) => void, repair: (root: string) => void, opts?: { re?: RegExp; all?: RegExp[]; count?: number }): void {
  test(name, () => {
    const root = makeRepo(r => { breakIt(r); addClaudeGhost(r) })
    const r = validate(root)
    assert.equal(r.code, 2, `отчёт: ${JSON.stringify(r)}`)
    assert.ok(r.findings.length > 0, 'пустой отчёт при коде 2')
    assert.ok(r.findings.every(f => f.check === 'registry-schema'), `посторонние находки: ${JSON.stringify(r.findings)}`)
    const re = opts?.re
    if (re) assert.ok(r.findings.some(f => re.test(f.message)), `ни одна находка не про ${opts.re}: ${JSON.stringify(r.findings.map(f => f.message))}`)
    if (opts?.all) for (const re of opts.all) assert.ok(r.findings.some(f => re.test(f.message)), `ни одна находка не про ${re}: ${JSON.stringify(r.findings.map(f => f.message))}`)
    if (opts?.count !== undefined) assert.equal(r.findings.length, opts.count, `ожидалось находок схемы ${opts.count}: ${JSON.stringify(r.findings.map(f => f.message))}`)
    repair(root)
    const r2 = validate(root)
    assert.equal(r2.code, 1, `после починки схемы дрейф не виден: ${JSON.stringify(r2)}`)
    assert.deepEqual(r2.findings.map(f => f.check), ['parity-claude'])
    removeClaudeGhost(root)
    expectParity(validate(root))
  })
}
