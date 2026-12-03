import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { Runner } from './types.mts'

function gitDir(run: Runner, root: string): string {
  const result = run('git', ['rev-parse', '--git-dir'], { cwd: root })
  if (result.code !== 0) throw new Error(`Не удалось определить git-dir: ${result.stderr.trim()}`)
  const dir = result.stdout.trim()
  return isAbsolute(dir) ? dir : join(root, dir)
}

function currentList(run: Runner, root: string): string | undefined {
  const result = run('git', ['sparse-checkout', 'list'], { cwd: root })
  if (result.code === 0) return result.stdout.trim()
  if (/not sparse/i.test(result.stderr)) return undefined
  throw new Error(`Не удалось прочитать sparse-checkout: ${result.stderr.trim()}`)
}

export function writeMarker(run: Runner, root: string): void {
  const list = currentList(run, root)
  if (list === undefined) throw new Error('sparse-checkout не включён после установки.')
  writeFileSync(join(gitDir(run, root), 'roadmap-isolation'), `${list}\n`)
}

export function isolationPlan(run: Runner, root: string): { state: 'release' | 'skip' | 'none'; marker: string; warning?: string } {
  const marker = join(gitDir(run, root), 'roadmap-isolation')
  const list = currentList(run, root)
  if (!existsSync(marker)) {
    return list === undefined
      ? { state: 'none', marker }
      : { state: 'skip', marker, warning: 'Изоляция не снята: маркер pick не найден, sparse-checkout настроен вручную.' }
  }
  if (readFileSync(marker, 'utf8').trim() !== list) {
    return { state: 'skip', marker, warning: 'Изоляция не снята: список шаблонов отличается от установленного pick.' }
  }
  return { state: 'release', marker }
}

export function releaseIsolation(run: Runner, root: string, plan: ReturnType<typeof isolationPlan> = isolationPlan(run, root)): { released: boolean; warning?: string } {
  if (plan.state !== 'release') return { released: false, ...(plan.warning ? { warning: plan.warning } : {}) }

  const disabled = run('git', ['sparse-checkout', 'disable'], { cwd: root })
  if (disabled.code !== 0) throw new Error(`Не удалось снять изоляцию: ${disabled.stderr.trim()}. Закрытие можно повторить.`)

  rmSync(plan.marker, { force: true })
  return { released: true }
}
