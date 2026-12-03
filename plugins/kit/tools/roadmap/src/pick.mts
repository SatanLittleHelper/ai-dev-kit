import { join } from 'node:path'
import { requireGit, revision } from './git.mts'
import { writeMarker } from './isolation.mts'
import { parseRoadmap } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import { gitRef } from './source.mts'
import { parseStateText, readState, serializeState, writeFileAtomic } from './state.mts'
import { statusOf } from './status.mts'
import { blocked, errorMessage, needsInput, ok } from './types.mts'
import type { CommandResponse, Io, RunResult, Runner } from './types.mts'

interface PickOptions {
  roadmap?: string
  branch?: string
  stepSlug?: string
  run: Runner
  env?: NodeJS.ProcessEnv
  io?: Io
}

type PickResponse = CommandResponse<{
  branch: string
  base: string
  stepFolder: string
  isolated: boolean
  warnings?: string[]
  note?: string
  flowCommand: string
}>

type Git = (...args: string[]) => RunResult

const shellArg = (value: string): string => /^[\w./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"

function sparseEnabled(git: Git): boolean {
  const result = git('config', '--bool', '--get', 'core.sparseCheckout')
  if (result.code === 1 && !result.stderr.trim()) return false
  return requireGit(result, 'Не удалось прочитать настройку sparse-checkout') === 'true'
}

function rollback(git: Git, original: string, branch: string, detached: boolean, statePath?: string, sparseAttempted = false): string {
  try {
    if (statePath) requireGit(git('--literal-pathspecs', 'checkout', '--', statePath), 'Не удалось восстановить файл состояния')
    if (sparseAttempted && sparseEnabled(git)) {
      requireGit(git('sparse-checkout', 'disable'), 'Не удалось отключить sparse-checkout')
    }
    const args = detached ? ['switch', '--detach', original] : ['switch', original]
    requireGit(git(...args), 'Не удалось вернуться в исходное положение')
    requireGit(git('branch', '-D', '--', branch), 'Не удалось удалить созданную ветку')
    return ''
  } catch (error) {
    const current = git('symbolic-ref', '-q', '--short', 'HEAD').stdout.trim()
      || git('rev-parse', 'HEAD').stdout.trim()
    return ` Откат прерван: ${errorMessage(error)}. Текущее положение: ${current || 'не удалось определить'}.`
  }
}

export function pickStep(root: string, id: string, options: PickOptions): PickResponse {
  const status = statusOf(root, { run: options.run, env: options.env })
  if (status.result === 'blocked') return status

  const matches = status.roadmaps
    .filter(roadmap => options.roadmap === undefined || roadmap.slug === options.roadmap)
    .flatMap(roadmap => roadmap.steps.filter(step => step.id === id).map(step => ({ slug: roadmap.slug, step })))
  if (!matches.length) return blocked(options.roadmap === undefined ? `Шаг ${id} не найден.` : `Шаг ${id} не найден в роадмапе «${options.roadmap}».`)
  if (matches.length > 1) return blocked(`Шаг ${id} найден в нескольких роадмапах: ${matches.map(match => match.slug).join(', ')}. Укажите нужный флагом --roadmap <слаг>.`)

  const [{ slug, step }] = matches
  if (step.status === 'closed') return blocked(`Шаг ${id} закрыт.`)
  if (step.status === 'in-flight') return blocked(`Шаг ${id} уже в работе в PR #${step.pr?.number}.`)
  if (step.status === 'blocked') {
    const dependencies = [...(step.waitingFor ?? []), ...(step.waitingPrs ?? []).map(number => `PR #${number}`)]
    return blocked(`Шаг ${id} ждёт: ${dependencies.join(', ')}.`)
  }

  const git: Git = (...args) => options.run('git', args, { cwd: root })
  try {
    if (requireGit(git('status', '--porcelain'), 'Не удалось проверить рабочее дерево')) {
      return blocked('Рабочее дерево содержит незаписанные изменения.')
    }

    const sha = step.baseSha
    if (!sha) return blocked(`Не определён коммит базы для шага ${id}.`)
    const source = gitRef(options.run, root, sha)
    const markdown = source.roadmapText(slug)
    const jira = markdown === undefined ? undefined : parseRoadmap(markdown).steps.find(item => item.id === id)?.ticket
    const ticket = jira && jira !== 'TBD' ? jira : (/^[A-Z]+-\d+$/.test(id) ? id : undefined)
    const branch = options.branch ?? ticket
    if (!branch) return needsInput(`Как назвать ветку для шага ${id}?`)
    const stepSlug = options.stepSlug
    if (stepSlug === undefined) return needsInput(`Какой слаг использовать для папки шага ${id}?`)
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(stepSlug)) return blocked(`Недопустимый слаг папки шага: ${stepSlug}.`)

    const head = git('symbolic-ref', '-q', '--short', 'HEAD')
    const detached = head.code === 1
    const original = detached ? revision(options.run, root, 'HEAD') : requireGit(head, 'Не удалось определить текущую ветку')
    const statePath = `docs/${slug}/roadmap-state.json`
    revision(options.run, root, sha)
    const file = source.read(statePath)
    if (file.kind === 'error') return blocked(file.message)
    const parsed = file.kind === 'ok' ? parseStateText(file.text) : undefined
    if (parsed?.kind === 'error') return blocked(parsed.message)
    if (!parsed?.state.steps.some(item => item.id === id)) return blocked(`Шаг ${id} отсутствует в состоянии коммита базы.`)

    const warnings = [...(status.warnings ?? [])]
    const base = step.base?.branch ?? `origin/${status.default}`
    let written = false
    let sparseAttempted = false
    let isolated = false

    requireGit(git('switch', '-c', branch, '--no-track', sha), `Не удалось создать ветку ${branch}`)
    try {
      const file = readState(join(root, statePath))
      if (file.kind !== 'ok') throw new Error(file.kind === 'error' ? file.message : 'Файл состояния отсутствует в рабочем дереве.')
      const selected = file.state.steps.find(item => item.id === id)
      if (!selected) throw new Error(`Шаг ${id} отсутствует в состоянии рабочей ветки.`)
      const stepFolder = selected.stepFolder || `docs/${slug}/steps/${stepSlug}/`
      if (!selected.stepFolder) {
        selected.stepFolder = stepFolder
        file.state.updatedAt = new Date().toISOString()
        writeFileAtomic(join(root, statePath), serializeState(file.state), options.io)
        written = true
      }

      const sparse = git('sparse-checkout', 'list')
      if ((sparse.code === 0 && sparse.stdout.trim()) || sparseEnabled(git)) {
        warnings.push('Изоляция пропущена: sparse-checkout уже настроен.')
      } else {
        const others = listRoadmaps(root).filter(roadmap => roadmap.slug !== slug)
        if (others.length) {
          const patterns = others.map(roadmap => `!/docs/${roadmap.slug.replace(/[\\*?\[\]]/g, '\\$&')}/`)
          sparseAttempted = true
          requireGit(git('sparse-checkout', 'set', '--no-cone', '/*', ...patterns), 'Не удалось изолировать роадмап')
          writeMarker(options.run, root)
          isolated = true
        }
      }

      const note = step.base && `База — PR #${step.base.pr} (${step.base.branch}). Укажите ветку ${step.base.branch} как целевую для PR этого шага.`
      const flowCommand = `flow start ${shellArg(ticket ?? id)} --step-dir ${shellArg(stepFolder.replace(/\/+$/, ''))}${ticket ? '' : ' --no-tracker'}`
      return ok({ branch, base, stepFolder, isolated, flowCommand, ...(note && { note }), ...(warnings.length && { warnings }) })
    } catch (error) {
      return blocked(errorMessage(error) + rollback(git, original, branch, detached, written ? statePath : undefined, sparseAttempted))
    }
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
