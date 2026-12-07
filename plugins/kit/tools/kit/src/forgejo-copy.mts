import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const SOURCE = 'plugins/kit/tools/forgejo'
const COPY = 'plugins/pr-flow-codex/forgejo'

function filesUnder(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(item => !item.isDirectory())
    .map(item => relative(root, join(item.parentPath, item.name)).split(sep).join('/'))
}

// Codex-плагин не видит файлы кита, поэтому держит копию src/ и cli/.
export function forgejoCopy(root: string): { files: Map<string, string>; extra: string[] } {
  const sources = ['src', 'cli'].flatMap(part => filesUnder(root, `${SOURCE}/${part}`))
  // Без источника копию не трогаем: иначе генерация удалила бы её целиком.
  if (!sources.length) {
    if (filesUnder(root, COPY).length) throw new Error(`${SOURCE}: нет источника для копии ${COPY}`)
    return { files: new Map(), extra: [] }
  }
  const files = new Map(sources.map(path => [COPY + path.slice(SOURCE.length), readFileSync(join(root, path), 'utf8')]))
  return { files, extra: filesUnder(root, COPY).filter(path => !files.has(path)) }
}
