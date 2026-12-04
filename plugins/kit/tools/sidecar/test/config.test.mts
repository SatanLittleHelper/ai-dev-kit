import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadDevConventions, section } from '../src/config.mts'
import { tmp } from './helpers.mts'

const setup = (project?: string, local?: string) => {
  const cwd = tmp(); mkdirSync(join(cwd, '.claude'), { recursive: true })
  if (project !== undefined) writeFileSync(join(cwd, '.claude/dev-conventions.json'), project)
  if (local !== undefined) writeFileSync(join(cwd, '.claude/dev-conventions.local.json'), local)
  return cwd
}

test('нет файлов — пустой конфиг', () => assert.deepEqual(section(loadDevConventions(setup()), 'sidecar'), {}))
test('local глубоко переопределяет project', () => {
  const cwd = setup('{"ticketPrefix":"T","sidecar":{"profile":"codex","review":{"timeoutMin":20}}}',
                   '{"sidecar":{"review":{"agent":"claude","timeoutMin":30}}}')
  const conv = loadDevConventions(cwd)
  assert.equal(section(conv, 'sidecar').review.agent, 'claude')
  assert.equal(section(conv, 'sidecar').review.timeoutMin, 30)
  assert.equal(section(conv, 'sidecar').profile, 'codex')   // сохранилось из проектного
  assert.equal(conv.config.ticketPrefix, 'T')
})
test('массивы заменяются целиком, scalars local побеждает', () => {
  const cwd = setup('{"a":[1,2],"b":1}', '{"a":[3],"b":2}')
  const c = loadDevConventions(cwd).config
  assert.deepEqual(c.a, [3]); assert.equal(c.b, 2)
})
test('битый local — ошибка с путём файла; проект не трогается', () => {
  const cwd = setup('{"x":1}', '{oops')
  assert.throws(() => loadDevConventions(cwd), /dev-conventions\.local\.json/)
})
