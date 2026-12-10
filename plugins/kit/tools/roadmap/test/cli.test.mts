import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { StateStep } from '../src/types.mts'
import { commitAll, git, pushAll, repoWithOrigin, roadmapMd, stateJson, stepIn, stepLine, stepState, tempDir, write } from './support.mts'

const CLI = fileURLToPath(new URL('../cli/main.mts', import.meta.url))
const STATE = 'docs/feat/roadmap-state.json'
const MD = 'docs/feat/2026-01-01-feat-roadmap.md'
const EST = '1–2д / agent: 0.5–1д'
const NO_TOKENS = { FORGEJO_TOKEN: '', GITEA_TOKEN: '', GH_TOKEN: '' }

interface Output { code: number; json: Record<string, unknown>; text: string }

const parse = (code: number | null, text: string): Output => {
  let json: Record<string, unknown> = {}
  try { json = JSON.parse(text) } catch { /* вывод --text не JSON */ }
  return { code: code ?? -1, json, text }
}

const cli = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Output => {
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...NO_TOKENS, ...env } })
  return parse(run.status, run.stdout)
}

// Асинхронный запуск нужен E2: пока CLI опрашивает Forgejo, тест обслуживает HTTP-сервер.
const cliAsync = (cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<Output> => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, ...NO_TOKENS, ...env } })
  let out = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.on('error', reject)
  child.on('close', code => resolve(parse(code, out)))
})

function repo(steps: StateStep[], lines: string[]) {
  const { origin, work } = repoWithOrigin()
  write(work, MD, roadmapMd(...lines))
  write(work, STATE, stateJson(steps))
  commitAll(work, 'init')
  pushAll(work)
  return { origin, work }
}

// Заглушки: git (подмена только get-url), gh (журнал вызовов, pr list отвечает []).
function stubs(remoteUrl: string): { env: NodeJS.ProcessEnv; log: string } {
  const dir = tempDir()
  const log = join(dir, 'calls.log')
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  write(dir, 'bin/git', `#!/bin/sh\nif [ "$1 $2 $3" = "remote get-url origin" ]; then echo "${remoteUrl}"; exit 0; fi\nexec "${realGit}" "$@"\n`)
  write(dir, 'bin/gh', `#!/bin/sh\necho "gh $@" >> "${log}"\nif [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo '[]'; fi\n`)
  chmodSync(join(dir, 'bin/git'), 0o755)
  chmodSync(join(dir, 'bin/gh'), 0o755)
  return { env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, GH_TOKEN: 'x', FORGEJO_TOKEN: 'x' }, log }
}

const heads = (dir: string): string => git(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes')
const originRefs = (origin: string): string => git(origin, 'for-each-ref', '--format=%(refname) %(objectname)')

test('E1: CLI возвращает коды выхода, точные result и поля, текстовый режим', () => {
  const good = repo([stepState('A1'), stepState('A2', { dependsOn: ['A1'] })], [stepLine('A1', { est: EST }), stepLine('A2', { est: EST, depends: ['A1'] })])
  const bad = repo(
    [stepState('A1', { estimate: { manual: { min: 1, max: 9 }, agent: { min: 1, max: 8 }, basis: 'initial', actualDays: null } })],
    [stepLine('A1', { est: '1–9д / agent: 1–8д' })],
  )
  const nested = join(good.work, 'docs', 'feat')

  const ok = cli(nested, ['validate', 'feat'])
  const problems = cli(bad.work, ['validate', 'feat'])
  const refused = cli(good.work, ['pick', 'A2', '--branch', 'b', '--step-slug', 's'])
  const noName = cli(good.work, ['pick', 'A1', '--step-slug', 's'])
  const text = cli(good.work, ['validate', 'feat', '--text'])

  assert.deepEqual([ok.code, ok.json.result], [0, 'ok'])
  assert.deepEqual([problems.code, problems.json.result], [1, 'blocked'])
  assert.ok(Array.isArray(problems.json.problems) && (problems.json.problems as { line?: number }[]).every(p => typeof p.line === 'number'))
  assert.deepEqual([refused.code, refused.json.result], [1, 'blocked'])
  assert.ok(typeof refused.json.reason === 'string' && (refused.json.reason as string).includes('A1'))
  assert.deepEqual([noName.code, noName.json.result], [2, 'needs-input'])
  assert.equal(typeof noName.json.question, 'string')
  assert.ok(Array.isArray(noName.json.options))
  assert.equal(text.code, 0)
  assert.throws(() => JSON.parse(text.text))
  assert.equal(git(good.work, 'branch', '--show-current'), 'trunk')
})

test('I2: CLI передаёт --ticket, выбирает ветку и возвращает tracked command', () => {
  const ticketed = repo([stepState('A2')], [stepLine('A2', { est: EST })])
  const picked = cli(ticketed.work, ['pick', 'A2', '--step-slug', 'core', '--ticket', 'ABC-42'])

  assert.deepEqual([picked.code, picked.json.result], [0, 'ok'])
  assert.equal(git(ticketed.work, 'branch', '--show-current'), 'ABC-42')
  assert.equal(picked.json.flowCommand, 'flow start ABC-42 --step-dir docs/feat/steps/core')
})

test('I1: предупреждение в --text стоит перед безтрекерной командой', () => {
  const ticketless = repo([stepState('A1')], [stepLine('A1', { est: EST })])
  const picked = cli(ticketless.work, ['pick', 'A1', '--branch', 'a1', '--step-slug', 's', '--text'])

  assert.equal(picked.code, 0)
  assert.match(picked.text, /Сначала получите явный выбор пользователя/i)
  assert.ok(picked.text.indexOf('Сначала получите явный выбор пользователя') < picked.text.indexOf('flow start A1 --step-dir docs/feat/steps/s --no-tracker'))
})

test('E2: команды не коммитят, не пушат и не создают PR; PR-синхронизация реально вызывает pr list', async () => {
  const lines = [stepLine('A1', { est: EST }), stepLine('A2', { est: EST })]
  const steps = [stepState('A1'), stepState('A2')]
  const forgejoRequests: string[] = []
  const server = createServer((req, res) => { forgejoRequests.push(`${req.method} ${req.url}`); res.setHeader('content-type', 'application/json'); res.end('[]') })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const forgejoUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/o/r.git`
  const GITHUB = 'https://github.com/o/r.git'
  try {
    const runs: { name: string; remote: string; args: string[]; prepare?: (work: string) => void; created?: string; prList?: 'gh' | 'forgejo' }[] = [
      { name: 'init', remote: GITHUB, args: ['init', 'fresh'], prepare: work => { write(work, 'docs/fresh/2026-01-01-fresh-roadmap.md', roadmapMd(stepLine('F1', { est: EST }))); commitAll(work, 'fresh'); git(work, 'push', '-q', 'origin', 'trunk') } },
      { name: 'estimate', remote: GITHUB, args: ['estimate', 'feat'] },
      { name: 'status github', remote: GITHUB, args: ['status'], prList: 'gh' },
      { name: 'status forgejo', remote: forgejoUrl, args: ['status'], prList: 'forgejo' },
      { name: 'pick', remote: GITHUB, args: ['pick', 'A1', '--branch', 'new', '--step-slug', 's'], created: 'new', prList: 'gh' },
    ]

    for (const item of runs) {
      const { origin, work } = repo(steps, lines)
      item.prepare?.(work)
      const { env, log } = stubs(item.remote)
      const before = heads(work)
      const originBefore = originRefs(origin)
      forgejoRequests.length = 0

      const res = await cliAsync(work, item.args, env)

      assert.deepEqual([res.code, res.json.result], [0, 'ok'], `${item.name}: ${res.text}`)
      const after = heads(work)
      if (item.created) {
        assert.equal(git(work, 'rev-parse', item.created), git(work, 'rev-parse', 'origin/trunk'), `${item.name}: вершина новой ветки равна базе`)
        assert.equal(after.split('\n').filter(line => !line.includes(`refs/heads/${item.created} `)).join('\n'), before, `${item.name}: прочие ссылки не изменились`)
      } else {
        assert.equal(after, before, `${item.name}: ссылки не изменились`)
      }
      assert.equal(originRefs(origin), originBefore, `${item.name}: origin не изменился`)
      const calls = existsSync(log) ? readFileSync(log, 'utf8') : ''
      assert.ok(!/create|merge|edit|close|comment|review/.test(calls), `${item.name}: заглушки не получили запросов на изменение PR: ${calls}`)
      assert.ok(forgejoRequests.every(request => request.startsWith('GET ')), `${item.name}: Forgejo получил не только чтение: ${forgejoRequests.join(', ')}`)
      if (item.prList === 'gh') assert.match(calls, /gh pr list/, `${item.name}: gh pr list вызван`)
      if (item.prList === 'forgejo') assert.ok(forgejoRequests.some(request => /\/pulls/.test(request)), `${item.name}: запрошен список PR Forgejo`)
      if (item.name.startsWith('status')) assert.equal((res.json.prSync as { state: string }).state, 'ok', `${item.name}: PR-синхронизация выполнена`)
    }
  } finally {
    server.close()
  }
})

test('E3 (U24): mark --blocked-by проходит CLI и меняет state', () => {
  const good = repo([stepState('A1')], [stepLine('A1', { est: EST })])
  const out = cli(good.work, ['mark', 'A1', '--roadmap', 'feat', '--blocked-by', 'analyst'])
  assert.deepEqual([out.code, out.json.result], [0, 'ok'])
  assert.deepEqual(stepIn(good.work, 'A1', 'feat').blockedBy, ['analyst'])
})

test('E4 (U25): mark --unblock проходит CLI и очищает state', () => {
  const good = repo([stepState('A1', { blockedBy: ['analyst'] })], [stepLine('A1', { est: EST })])
  const out = cli(good.work, ['mark', 'A1', '--roadmap', 'feat', '--unblock'])
  assert.deepEqual([out.code, out.json.result], [0, 'ok'])
  assert.deepEqual(stepIn(good.work, 'A1', 'feat').blockedBy, [])
})
