import { updateStepText } from './json-edit.mts'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { requireGit, revision } from './git.mts'
import { writeMarker } from './isolation.mts'
import { parseRoadmap } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import { gitRef } from './source.mts'
import { parseStateText, readState, writeFileAtomic } from './state.mts'
import { statusOf } from './status.mts'
import { blocked, errorMessage, needsInput, ok } from './types.mts'
import type { CommandResponse, Io, RunResult, Runner } from './types.mts'

interface PickOptions {
  roadmap?: string
  branch?: string
  stepSlug?: string
  ticket?: string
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

export const shellArg = (value: string): string => /^[\w./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"

function sparseEnabled(git: Git): boolean {
  const result = git('config', '--bool', '--get', 'core.sparseCheckout')
  if (result.code === 1 && !result.stderr.trim()) return false
  return requireGit(result, 'Не удалось прочитать настройку sparse-checkout') === 'true'
}

function rollback(git: Git, original: string, branch: string, detached: boolean, writtenPaths: string[] = [], sparseAttempted = false, adopted = false): string {
  try {
    if (writtenPaths.length) requireGit(git('--literal-pathspecs', 'checkout', '--', ...writtenPaths), 'Не удалось восстановить изменённые файлы')
    if (sparseAttempted && sparseEnabled(git)) {
      requireGit(git('sparse-checkout', 'disable'), 'Не удалось отключить sparse-checkout')
    }
    if (adopted) return ''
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
  const git: Git = (...args) => options.run('git', args, { cwd: root })
  const head = git('symbolic-ref', '-q', '--short', 'HEAD')
  const current = head.code === 0 ? head.stdout.trim() : undefined
  const adopted = step.status === 'in-flight' && step.local !== undefined && step.local.branch === current
  if (step.status === 'closed') return blocked(`Шаг ${id} закрыт.`)
  if (step.status === 'in-flight' && !adopted) {
    return blocked(step.local ? `Шаг ${id} запущен локально в ветке ${step.local.branch}.` : `Шаг ${id} уже в работе в PR #${step.pr?.number}.`)
  }
  if (step.status === 'blocked') {
    const dependencies = [...(step.waitingFor ?? []), ...(step.waitingPrs ?? []).map(number => `PR #${number}`)]
    return blocked(`Шаг ${id} ждёт: ${dependencies.join(', ')}.`)
  }

  try {
    if (requireGit(git('status', '--porcelain'), 'Не удалось проверить рабочее дерево')) {
      return blocked('Рабочее дерево содержит незаписанные изменения.')
    }

    const sha = adopted ? revision(options.run, root, 'HEAD') : step.baseSha
    if (!sha) return blocked(`Не определён коммит базы для шага ${id}.`)
    const source = gitRef(options.run, root, sha)
    const markdown = source.roadmapText(slug)
    const roadmapStep = markdown === undefined ? undefined : parseRoadmap(markdown).steps.find(item => item.id === id)
    const jira = roadmapStep?.ticket
    const statePath = `docs/${slug}/roadmap-state.json`
    const baseStateFile = source.read(statePath)
    if (baseStateFile.kind === 'error') return blocked(baseStateFile.message)
    if (baseStateFile.kind !== 'ok') return blocked(`Состояние шага ${id} отсутствует в коммите базы.`)
    const baseState = parseStateText(baseStateFile.text)
    if (baseState.kind === 'error') return blocked(baseState.message)
    const baseStateStep = baseState.state.steps.find(item => item.id === id)
    if (!baseStateStep) return blocked(`Шаг ${id} отсутствует в состоянии коммита базы.`)

    if (options.ticket !== undefined) {
      if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(options.ticket)) return blocked(`Недопустимый ключ Jira: ${options.ticket}.`)
      if (jira !== 'TBD') return blocked(`--ticket можно использовать только для шага с Jira: TBD (шаг ${id}: ${jira ?? 'тег отсутствует'}).`)
      if (baseStateStep.ticket !== 'TBD') return blocked(`Шаг ${id} уже связан с Jira ключом ${baseStateStep.ticket}.`)
    }

    const idIsTicket = /^[A-Z][A-Z0-9_]*-\d+$/.test(id)
    const ticket = options.ticket ?? (jira === 'TBD' ? undefined : jira ?? (idIsTicket ? id : undefined))
    const branch = adopted ? current : options.branch ?? ticket
    if (!branch) return needsInput(`Как назвать ветку для шага ${id}?`)
    const stepSlug = options.stepSlug
    if (stepSlug === undefined) return needsInput(`Какой слаг использовать для папки шага ${id}?`)
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(stepSlug)) return blocked(`Недопустимый слаг папки шага: ${stepSlug}.`)

    const detached = head.code === 1
    const original = detached ? revision(options.run, root, 'HEAD') : requireGit(head, 'Не удалось определить текущую ветку')
    const roadmapRef = listRoadmaps(root, slug)[0]
    if (options.ticket && !roadmapRef) return blocked(`Не найден файл роадмапа «${slug}».`)
    const roadmapPath = roadmapRef ? relative(root, roadmapRef.roadmapFile) : undefined
    revision(options.run, root, sha)

    const warnings = [...(status.warnings ?? [])]
    const base = step.base?.branch ?? `origin/${status.default}`
    const writtenPaths: string[] = []
    let sparseAttempted = false
    let isolated = false

    if (!adopted) requireGit(git('switch', '-c', branch, '--no-track', sha), `Не удалось создать ветку ${branch}`)
    try {
      const file = readState(join(root, statePath))
      if (file.kind !== 'ok') throw new Error(file.kind === 'error' ? file.message : 'Файл состояния отсутствует в рабочем дереве.')
      const selected = file.state.steps.find(item => item.id === id)
      if (!selected) throw new Error(`Шаг ${id} отсутствует в состоянии рабочей ветки.`)
      const stepFolder = selected.stepFolder || `docs/${slug}/steps/${stepSlug}/`
      let changed = false
      if (options.ticket && roadmapStep && roadmapPath) {
        const workingMarkdown = readFileSync(join(root, roadmapPath), 'utf8')
        const lines = workingMarkdown.split(/\r?\n/)
        const originalLine = lines[roadmapStep.line - 1]
        if (originalLine === undefined) throw new Error(`Строка шага ${id} отсутствует в файле роадмапа.`)
        const updatedLine = originalLine.replace(/\(Jira:\s*[^()]*\)/, `(Jira: ${options.ticket})`)
        if (updatedLine === originalLine) throw new Error(`Не удалось обновить Jira тег шага ${id}.`)
        lines[roadmapStep.line - 1] = updatedLine
        const lineEnding = workingMarkdown.includes('\r\n') ? '\r\n' : '\n'
        writeFileAtomic(join(root, roadmapPath), lines.join(lineEnding), options.io)
        writtenPaths.push(roadmapPath)
        selected.ticket = options.ticket
        changed = true
      }
      if (!selected.stepFolder) {
        selected.stepFolder = stepFolder
        changed = true
      }
      if (changed) {
        const stateText = readFileSync(join(root, statePath), 'utf8')
        writeFileAtomic(join(root, statePath), updateStepText(stateText, id, selected.ticket, selected.stepFolder, !!options.ticket), options.io)
        writtenPaths.push(statePath)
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

      const baseNote = step.base && `База — PR #${step.base.pr} (${step.base.branch}). Укажите ветку ${step.base.branch} как целевую для PR этого шага.`
      const notes = [
        baseNote,
        !ticket && 'Сначала получите явный выбор пользователя: подготовить Jira задачу через jira-writer или продолжить без тикета. Команда с --no-tracker допустима только после выбора без Jira.',
      ].filter((value): value is string => Boolean(value))
      const note = notes.length ? notes.join(' ') : undefined
      const flowCommand = `flow start ${shellArg(ticket ?? id)} --step-dir ${shellArg(stepFolder.replace(/\/+$/, ''))}${ticket ? '' : ' --no-tracker'}`
      return ok({ branch, base, stepFolder, isolated, flowCommand, ...(note && { note }), ...(warnings.length && { warnings }) })
    } catch (error) {
      return blocked(errorMessage(error) + rollback(git, original, branch, detached, writtenPaths, sparseAttempted, adopted))
    }
  } catch (error) {
    return blocked(errorMessage(error))
  }
}

