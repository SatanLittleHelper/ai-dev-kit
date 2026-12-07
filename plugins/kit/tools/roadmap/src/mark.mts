import { realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { renderEstimate } from './estimate.mts'
import { isInside } from './archive.mts'
import { locateStep } from './locate.mts'
import { serializeState, writeIfUnchanged } from './state.mts'
import { blocked, errorMessage, ok, STATUSES } from './types.mts'
import type { CommandResponse, Range } from './types.mts'

interface MarkOptions {
  roadmap?: string
  status?: string
  spec?: string
  plan?: string
  testPlan?: string
  manual?: Range
  agent?: Range
  basis?: string
  replace?: boolean
  clear?: string
  blockedBy?: string
  unblock?: boolean
}

const MARK_STATUSES = ['spec-drafted', 'spec-validated', 'plan-drafted'] as const
const BASES = ['initial', 'spec-validated', 'plan-drafted']
const validRange = ({ min, max }: Range): boolean => Number.isFinite(min) && Number.isFinite(max) && min <= max

export function markStep(root: string, id: string, options: MarkOptions, hooks?: { beforeWrite?(file: string): void }): CommandResponse<{ id: string }> {
  if (!options.roadmap) return blocked('Укажите --roadmap <слаг>.')
  try {
    const located = locateStep(root, id, options.roadmap)
    if ('result' in located) return located

    const { ref, state, stateText, markdown, step } = located
    if (step.status === 'closed') return blocked(`Шаг ${id} уже закрыт.`)

    const { status, manual, agent, basis, clear, replace, blockedBy, unblock } = options
    if (blockedBy !== undefined && unblock) return blocked('--blocked-by и --unblock исключают друг друга.')
    const sources = blockedBy?.split(',').map(item => item.trim()).filter(Boolean)
    if (sources && !sources.length) return blocked('--blocked-by: укажите хотя бы один источник, например --blocked-by analyst.')
    const nextBlockedBy = unblock ? [] : sources

    const nextStatus = MARK_STATUSES.find(candidate => candidate === status)
    if (status !== undefined && nextStatus === undefined) return blocked(`Недопустимый статус: ${status}.`)
    if (clear !== undefined && clear !== 'test-plan') return blocked('Для --clear допустимо только test-plan.')
    if (clear && options.testPlan !== undefined) return blocked('Укажите либо --test-plan, либо --clear test-plan.')

    const editingEstimate = manual !== undefined || agent !== undefined || basis !== undefined
    const estimate = editingEstimate && manual && agent && basis && BASES.includes(basis) && validRange(manual) && validRange(agent)
      ? { manual, agent, basis, actualDays: step.estimate?.actualDays ?? null }
      : undefined
    if (editingEstimate && !estimate) return blocked('Укажите вместе допустимые --manual, --agent и --basis.')

    const paths = [
      ['specPath', options.spec],
      ['planPath', options.plan],
      ['testPlanPath', options.testPlan],
    ] as const
    const firstPath = paths.find(([, path]) => path !== undefined)?.[1]
    if (!nextStatus && !clear && !estimate && firstPath === undefined && !nextBlockedBy) {
      return blocked('Укажите хотя бы одну операцию mark.')
    }

    const original = JSON.stringify(step)
    if (firstPath !== undefined) {
      const base = resolve(ref.dir, 'steps')
      const folder = resolve(root, step.stepFolder ?? dirname(firstPath))
      const name = relative(base, folder)
      if (!name || name.startsWith('.') || name.includes(sep) || isAbsolute(name)) {
        return blocked(`Папка шага должна находиться внутри docs/${ref.slug}/steps/.`)
      }
      const canonical = realpathSync(folder)
      if (!isInside(realpathSync(root), canonical) || !isInside(realpathSync(base), canonical)) {
        return blocked(`Папка шага выходит за пределы docs/${ref.slug}/steps/.`)
      }
      if (state.steps.some(other => {
        if (other === step || !other.stepFolder) return false
        const otherFolder = resolve(root, other.stepFolder)
        if (otherFolder === folder) return true
        try {
          return realpathSync(otherFolder) === canonical
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
          throw error
        }
      })) {
        return blocked(`Папка ${name} уже занята другим шагом.`)
      }

      for (const [field, path] of paths) {
        if (path === undefined) continue
        const absolute = resolve(root, path)
        if (isAbsolute(path) || path.split(/[\\/]/).includes('..') || !isInside(folder, absolute)
          || !isInside(canonical, realpathSync(absolute)) || !statSync(absolute).isFile()) {
          return blocked(`Путь ${path} должен указывать на файл в папке шага.`)
        }
        const normalized = relative(root, absolute).split(sep).join('/')
        if (step[field] && step[field] !== normalized && !replace) {
          return blocked(`Чтобы заменить ${step[field]} на ${normalized}, укажите --replace.`)
        }
        step[field] = normalized
      }
      if (!step.stepFolder) step.stepFolder = `${relative(root, folder).split(sep).join('/')}/`
    }
    if (clear) step.testPlanPath = null
    if (nextBlockedBy) step.blockedBy = nextBlockedBy
    if (nextStatus && STATUSES.indexOf(nextStatus) > STATUSES.indexOf(step.status)) step.status = nextStatus
    if (estimate) step.estimate = estimate

    const nextMarkdown = estimate ? renderEstimate(markdown, state.steps).text : markdown
    const changedMarkdown = nextMarkdown !== markdown
    if (!changedMarkdown && JSON.stringify(step) === original) return ok({ id })

    state.updatedAt = new Date().toISOString()
    if (changedMarkdown) {
      hooks?.beforeWrite?.(ref.roadmapFile)
      writeIfUnchanged(ref.roadmapFile, markdown, nextMarkdown)
    }
    try {
      hooks?.beforeWrite?.(ref.stateFile)
      writeIfUnchanged(ref.stateFile, stateText, serializeState(state))
    } catch (error) {
      if (changedMarkdown) {
        try {
          writeIfUnchanged(ref.roadmapFile, nextMarkdown, markdown)
        } catch (rollbackError) {
          return blocked(`${errorMessage(error)} Сверьте ${ref.roadmapFile}: ${errorMessage(rollbackError)}`)
        }
      }
      throw error
    }
    return ok({ id })
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
