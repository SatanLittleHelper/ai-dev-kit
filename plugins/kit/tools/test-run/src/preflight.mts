import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { alive, blocked, listApps, loadTesting, needsInput, ok, portOpen, readState, unverifiedApps, unverifiedReason, type Response } from './common.mts'

const DEFAULT_PORTS: Record<string, number> = { 'postgres:': 5432, 'postgresql:': 5432, 'mysql:': 3306, 'mongodb:': 27017, 'redis:': 6379 }

function databaseAddress(root: string): { host: string; port: number } | undefined {
  const file = join(root, '.env')
  if (!existsSync(file)) return undefined
  const value = /^DATABASE_URL=(.*)$/m.exec(readFileSync(file, 'utf8'))?.[1].trim().replace(/^(["'])(.*)\1$/, '$2')
  if (!value || !URL.canParse(value)) return undefined
  const url = new URL(value)
  const port = Number(url.port) || DEFAULT_PORTS[url.protocol]
  return url.hostname && port ? { host: url.hostname, port } : undefined
}

export async function preflight(root: string): Promise<Response> {
  const testing = loadTesting(root)
  let suggestedInfraCheck: string | undefined

  if (testing.infraCheck) {
    const check = spawnSync(testing.infraCheck, { cwd: root, shell: true, stdio: 'ignore', timeout: 60_000 })
    if (check.status !== 0) return blocked('Инфраструктура недоступна: проверка testing.infraCheck завершилась ошибкой.')
  } else {
    const address = databaseAddress(root)
    if (!address) return needsInput('Чем проверить инфраструктуру? Задайте testing.infraCheck в .claude/dev-conventions.json (если инфраструктура не нужна — "true").')
    if (!(await portOpen(address.port, address.host))) {
      return blocked(`Инфраструктура недоступна: ${address.host}:${address.port} из DATABASE_URL не принимает соединения.`)
    }
    suggestedInfraCheck = `nc -z ${address.host} ${address.port}`
  }

  const state = readState(root)
  const unverified = unverifiedApps(state)
  if (unverified.length) return blocked(unverifiedReason(unverified))
  const stale = (state?.apps ?? []).filter(alive).map(entry => entry.name)
  if (stale.length) {
    return needsInput(`Остались процессы прошлого прогона: ${stale.join(', ')}. Остановить их (команда stop)?`, { apps: stale, options: ['stop', 'abort'] })
  }

  return ok({ apps: listApps(root, testing), ...(suggestedInfraCheck ? { suggestedInfraCheck } : {}) })
}
