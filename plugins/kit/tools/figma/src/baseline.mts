import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import * as cache from './cache.mts'
import { lookup, stamp, writing, type Context } from './context.mts'
import { CliError } from './errors.mts'
import { nodeUrl } from './link.mts'
import { readRender, renderFound } from './render.mts'

const TYPES = new Set(['FRAME', 'COMPONENT', 'INSTANCE'])
const SCALE = 2
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const metaPath = (png: string): string => png.replace(/\.png$/, '.figma.json')

export async function baseline(ctx: Context, id: string, out: string, file?: string): Promise<object> {
  if (!out.endsWith('.png')) throw new CliError('--out должен указывать на .png', 'usage', 2)
  return writing(ctx, async () => {
    const found = lookup(ctx, id, file)
    if (!TYPES.has(found.node.type)) throw new CliError(`Эталоном может быть фрейм, компонент или инстанс, а не ${found.node.type}.`, 'usage', 2)
    const [rendered] = await renderFound(ctx, [found], 'png')
    const png = readRender(ctx, rendered)
    const { width, height } = found.node.absoluteBoundingBox
    const off = (actual: number, size: number) => Math.abs(actual - size * SCALE) > SCALE
    if (off(png.readUInt32BE(16), width) || off(png.readUInt32BE(20), height)) {
      throw new CliError(`Картинка ${png.readUInt32BE(16)}×${png.readUInt32BE(20)} не равна двойному размеру узла ${width}×${height}: Figma уменьшила её или у узла есть выступающие эффекты.`, 'size')
    }
    const target = resolve(ctx.deps.cwd, out)
    const meta = { url: nodeUrl(found.key, id), file: found.key, node: id, version: found.entry.version ?? null, width, height, scale: SCALE, sha256: sha256(png), verified: false }
    cache.write(target, png)
    cache.write(metaPath(target), `${JSON.stringify(meta, null, 2)}\n`)
    return {
      result: 'ok', path: out, width, height, scale: SCALE, unverified: true,
      warning: 'Соответствие картинки параметрам не подтверждено: сверьте эталон с макетом глазами.',
      ...stamp(ctx, found.entry.fetchedAt),
    }
  })
}

function cached(ctx: Context, node: string, file: string) {
  try {
    return lookup(ctx, node, file)
  } catch (error) {
    if (error instanceof CliError && error.kind === 'not-found') return undefined
    throw error
  }
}

function hints(ctx: Context, png: string, git: cache.Git): string[] {
  const shown = relative(ctx.deps.cwd, png)
  const meta = metaPath(png)
  if (!existsSync(meta)) return [`метаданных нет: baseline <узел> --out ${shown}`]
  const { url, file, node, version, sha256: expected } = JSON.parse(readFileSync(meta, 'utf8'))
  const command = `baseline '${node}' --file ${file} --out ${shown}`
  const found = cached(ctx, node, file)
  const stored = found && cache.renderPath(ctx.dir, file, found.node, found.entry, 'png')
  const same = stored && existsSync(stored) && sha256(readFileSync(stored)) === expected
  const fresh = 'новый эталон (может отличаться от прежнего, сверьте с макетом): '
  const result = same ? [command] : [`${fresh}${found ? '' : `pull '${url}', затем `}${command}`]
  const cwd = dirname(png)
  const committed = git(cwd, ['ls-files', '--error-unmatch', basename(png), basename(meta)]).status === 0
    && git(cwd, ['diff', '--quiet', 'HEAD', '--', basename(meta)]).status === 0
  return committed ? [`git restore ${shown}`, ...result] : result
}

export function check(ctx: Context, dir: string) {
  const base = resolve(ctx.deps.cwd, dir)
  if (!existsSync(base)) throw new CliError(`Каталога эталонов ${dir} нет.`, 'usage', 2)
  const names = readdirSync(base, { recursive: true }).map(String)
  const pngs = new Set([
    ...names.filter(name => name.endsWith('.png') && !name.endsWith('.mockup.png')),
    ...names.filter(name => name.endsWith('.figma.json')).map(name => name.replace(/\.figma\.json$/, '.png')),
  ])
  let cachedAt: string | null = null
  const problems = [...pngs].sort().flatMap(name => {
    const png = join(base, name)
    const meta = existsSync(metaPath(png)) ? JSON.parse(readFileSync(metaPath(png), 'utf8')) : undefined
    if (meta) cachedAt ??= cache.entries(ctx.dir, meta.file)[0]?.fetchedAt ?? null
    // эталон могли заменить скриншотом приложения: тогда метаданные описывают макет рядом
    const mockup = png.replace(/\.png$/, '.mockup.png')
    const figma = existsSync(mockup) ? mockup : png
    const problem = !existsSync(png) ? 'нет PNG' : !meta ? 'нет метаданных' : sha256(readFileSync(figma)) !== meta.sha256 ? 'PNG расходится с метаданными' : undefined
    return problem ? [{ path: relative(ctx.deps.cwd, png), problem, restore: hints(ctx, png, ctx.deps.git ?? cache.realGit) }] : []
  })
  return { result: problems.length ? 'failed' as const : 'ok' as const, checked: pngs.size, problems, ...stamp(ctx, cachedAt) }
}
