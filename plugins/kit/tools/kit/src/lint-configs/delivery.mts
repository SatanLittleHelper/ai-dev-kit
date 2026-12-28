import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const MANIFEST = 'manifest.json'
type Files = Record<string, Buffer>

function collect(dir: string, prefix: string, out: Files): void {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name), rel = prefix ? `${prefix}/${name}` : name
    const stat = lstatSync(path)
    if (stat.isDirectory()) collect(path, rel, out)
    else if (stat.isFile()) out[rel] = readFileSync(path)
    else throw new Error(`недопустимый тип файла: ${path}`)
  }
}

export function prepareDelivery(root: string, kit: string): { files?: Files; error?: string } {
  const target = join(root, '.shared-rules')
  const files: Files = {}
  collect(join(kit, 'configs/lint'), 'configs/lint', files)
  for (const name of ['prettier.mjs', 'smoke.mjs']) {
    const single = join(kit, 'configs', name)
    if (existsSync(single)) files[`configs/${name}`] = readFileSync(single)
  }
  if (existsSync(target)) {
    try {
      if (!lstatSync(target).isDirectory()) throw new Error('цель не является каталогом')
      const current: Files = {}
      collect(target, '', current)
      const manifest = JSON.parse(current[MANIFEST].toString()) as { version: number; files: Record<string, string> }
      delete current[MANIFEST]
      if (manifest.version !== 1 || !manifest.files || typeof manifest.files !== 'object') throw new Error('неверный манифест')
      const expected = Object.keys(manifest.files).sort(), actual = Object.keys(current).sort()
      if (JSON.stringify(expected) !== JSON.stringify(actual) || expected.some(path => digest(current[path]) !== manifest.files[path])) throw new Error('копия изменена, удалена или содержит посторонние файлы')
    } catch (error) {
      return { error: `.shared-rules: ${(error as Error).message}; сохраните свои изменения и восстановите управляемую копию` }
    }
  }
  const manifest = { version: 1, files: Object.fromEntries(Object.entries(files).map(([path, data]) => [path, digest(data)])) }
  files[MANIFEST] = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)
  const paths = Object.keys(files).map(path => `.shared-rules/${path}`)
  const ignored = spawnSync('git', ['check-ignore', '--no-index', '--', ...paths], { cwd: root, encoding: 'utf8' })
  if (ignored.status === 0) return { error: `файлы исключены Git: ${ignored.stdout.trim()}; измените правила игнорирования` }
  return { files }
}

export function publishDelivery(root: string, files: Files, writes: { abs: string; text: string }[]): void {
  const target = join(root, '.shared-rules'), suffix = randomUUID()
  const stage = join(root, `.shared-rules-stage-${suffix}`), backup = join(root, `.shared-rules-backup-${suffix}`)
  const originals = new Map(writes.map(item => [item.abs, existsSync(item.abs) ? readFileSync(item.abs) : undefined]))
  const written: string[] = []
  let backed = false, published = false
  try {
    mkdirSync(stage)
    for (const [path, data] of Object.entries(files)) {
      const dest = join(stage, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    }
    if (existsSync(target)) { renameSync(target, backup); backed = true }
    renameSync(stage, target); published = true
    for (const item of writes) { written.push(item.abs); writeFileSync(item.abs, item.text) }
    if (backed) rmSync(backup, { recursive: true })
  } catch (error) {
    const failures: string[] = []
    for (const path of written.reverse()) {
      const data = originals.get(path)
      try { if (data === undefined) rmSync(path, { force: true }); else writeFileSync(path, data) } catch { failures.push(relative(root, path)) }
    }
    if (published) rmSync(target, { recursive: true, force: true })
    if (backed) renameSync(backup, target)
    throw new Error(`не удалось применить общие правила (${relative(root, target)}): ${(error as Error).message}${failures.length ? `; не удалось восстановить: ${failures.join(', ')}` : ''}`)
  } finally { rmSync(stage, { recursive: true, force: true }) }
}
