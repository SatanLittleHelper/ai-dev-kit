import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// У каждой заявки неизменяемое имя. После обрыва можно удалить только заявку
// умершего PID, не затрагивая новую блокировку другого процесса.
export function acquireClaim(path: string, busy: (pid: number) => Error): () => void {
  const dir = dirname(path)
  const prefix = basename(path) + '.'
  mkdirSync(dir, { recursive: true })
  const own = prefix + process.pid + '.' + randomUUID()
  writeFileSync(join(dir, own), new Date().toISOString(), { flag: 'wx', mode: 0o600 })
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix) || name === own) continue
      const pid = Number(name.slice(prefix.length).split('.')[0])
      if (isAlive(pid)) throw busy(pid)
      rmSync(join(dir, name), { force: true })
    }
    return () => rmSync(join(dir, own), { force: true })
  } catch (error) {
    rmSync(join(dir, own), { force: true })
    throw error
  }
}
