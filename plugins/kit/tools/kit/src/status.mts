import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Runner } from './update.mts'
import { resolveAgents, SUBMODULE, UpdateBlocked } from './update-config.mts'
import { checkSchema, loadRegistry } from './registry.mts'
import { detectAgents } from './doctor/agents.mts'
import { writtenChecks } from './doctor/written.mts'

export function status(o: { cwd: string; agents?: string; text?: boolean }, runner: Runner): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  const blocked = (reason: string) => ({ code: 2 as const, stdout: '', stderr: `${reason}\n` })
  try {
    const top = runner.run('git', ['rev-parse', '--show-toplevel'], o.cwd, { timeout: 5_000, readOnly: true })
    if (top.code !== 0) return blocked('это не git-репозиторий')
    const root = realpathSync(top.stdout.trim() || o.cwd)
    const registry = loadRegistry(join(root, SUBMODULE))
    if (!registry.ok) return blocked(registry.message)
    const schema = checkSchema(registry.entries)
    if (schema.length) return blocked(schema.map(f => f.message).join(', '))
    const chosen = resolveAgents(root, o.agents)
    const agents = chosen ?? detectAgents(root)
    const written = writtenChecks(agents, { root, entries: registry.entries as never, runner })
    const components = written.checks.filter(c => c.layer === 'written').map(({ id, agent, status, message }) => ({ id, agent, layer: 'written', status, message }))
    const report = { result: 'ok', agents, agentsFrom: o.agents !== undefined ? 'argument' : chosen ? 'config' : 'files', components }
    return { code: 0 as const, stdout: o.text ? components.map(c => `${c.id}: ${c.status}`).join('\n') + '\n' : `${JSON.stringify(report, null, 2)}\n`, stderr: '' }
  } catch (e) { return blocked(e instanceof UpdateBlocked ? e.message : `status прервался: ${(e as Error).message}`) }
}
