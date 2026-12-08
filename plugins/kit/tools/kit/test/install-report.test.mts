import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { dispatch } from '../cli/run.mts'
import type { InstallContext } from '../src/install/install.mts'
import { bareProject, fakeRunner, type Fake } from './doctor-support.mts'

const silent: InstallContext = {
  tty: false,
  prompt: () => {
    throw new Error('без терминала вопрос задавать нельзя')
  },
}

const run = (fake: Fake = {}, args: string[] = ['--agents', 'claude']) => {
  const root = bareProject()
  const r = dispatch(['install', ...args], root, fakeRunner(root, fake), silent)
  return { ...r, report: () => JSON.parse(r.stdout) }
}
const component = (report: any, id: string) => report.components.find((c: { id: string }) => c.id === id)

describe('install: итоговый отчёт', () => {
  test('установленные плагины подтверждены списком CLI, нужен перезапуск', () => {
    const r = run()
    assert.equal(r.code, 0, r.stdout)
    assert.equal(component(r.report(), 'kit@ai-dev-kit').confirmed, 'ok')
    assert.deepEqual(r.report().restartAgents, ['claude'])
    assert.deepEqual(r.report().issues, [])
  })

  test('плагина нет в списке CLI — failed с командой починки и код 1', () => {
    const r = run({ claude: [] })
    assert.equal(r.code, 1)
    const row = component(r.report(), 'kit@ai-dev-kit')
    assert.equal(row.confirmed, 'failed')
    assert.match(row.fix, /install-mods\.sh/)
  })

  test('без CLI подтверждения нет: unchecked, код 0, перезапуск не предлагается', () => {
    const r = run({ missing: ['claude'] })
    assert.equal(r.code, 0, r.stdout)
    assert.equal(component(r.report(), 'kit@ai-dev-kit').confirmed, 'unchecked')
    assert.deepEqual(r.report().restartAgents, [])
  })

  test('упавший шаг попадает в issues с исполнимой командой повтора', () => {
    const r = run({ on: line => line.includes('migrate-legacy-skills') ? { code: 1, stderr: 'no npx' } : undefined })
    assert.equal(r.code, 1)
    const [issue] = r.report().issues
    assert.equal(issue.step, 'migrate')
    assert.equal(issue.fix, 'node .claude/ai-dev-kit/plugins/kit/tools/kit/cli/main.mts install --agents claude')
  })

  test('--text называет неподтверждённый плагин и агентов для перезапуска', () => {
    const r = run({ claude: [] }, ['--agents', 'claude', '--text'])
    assert.match(r.stdout, /claude: kit@ai-dev-kit — не подтверждён/)
    assert.match(r.stdout, /перезапустите: claude/)
  })
})
