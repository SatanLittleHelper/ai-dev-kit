import { existsSync, mkdirSync, openSync, closeSync, fchmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { Artifact } from '../adapter.mts'

export function applyArtifacts(root: string, artifacts: Artifact[]): { written: string[] } {
  const changes = artifacts.filter(a => { const t = join(root, a.path); return !existsSync(t) || !readFileSync(t).equals(Buffer.from(a.content)) })
  let i = 0
  const failAt = process.env.KIT_INSTALL_FAIL_APPLY ? Number(process.env.KIT_INSTALL_FAIL_APPLY) : -1
  for (const a of changes) {
    if (++i === failAt) throw new Error(`инъекция отказа записи #${i}`)
    const target = join(root, a.path); mkdirSync(dirname(target), { recursive: true })
    const mode = existsSync(target) ? statSync(target).mode : 0o644
    const tmp = `${target}.kit-install-${randomUUID()}.tmp`; const fd = openSync(tmp, 'wx', mode)
    try { try { writeFileSync(fd, a.content); fchmodSync(fd, mode) } finally { closeSync(fd) }; renameSync(tmp, target) } finally { rmSync(tmp, { force: true }) }
  }
  return { written: changes.map(a => a.path) }
}
