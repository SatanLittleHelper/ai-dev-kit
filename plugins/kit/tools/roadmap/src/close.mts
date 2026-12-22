import { appendFileSync, existsSync, lstatSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { archiveCopy, assertInside, classifyArchive, isInside, removeEmpty, sha256, verifyArchive } from './archive.mts'
import { isolationPlan, releaseIsolation } from './isolation.mts'
import { FLOW_CLI } from './flow-cli.mts'
import { forget, knownArtifact, stepDocument, workingFiles } from './finish.mts'
import { locateStep } from './locate.mts'
import { parseRoadmap } from './parse.mts'
import { updateStateText, writeIfUnchanged } from './state.mts'
import { blocked, errorMessage, needsInput, ok } from './types.mts'
import type { CommandResponse, Estimate, Io, Runner } from './types.mts'

const HASH = /^[a-f0-9]{64}$/i

interface CloseHooks {
  failAfter?: 'copy' | 'checkbox' | 'plan-1' | 'plan-2' | 'isolation'
  failCopyOn?: number
  failShaWrite?: boolean
  failBetweenRenames?: boolean
  mutateSource?: boolean
  beforeWrite?(file: string): void
}

interface CloseOptions {
  run: Runner
  roadmap?: string
  days?: number
  gap?: number
  noFlow?: boolean
  dryRun?: boolean
  env?: NodeJS.ProcessEnv
  io?: Io
  hooks?: CloseHooks
}

interface FlowDocument {
  path: string
  hash: string
}

interface CloseTask {
  id: string
  closeReady: boolean
  documents: Partial<Record<'plan' | 'testPlan' | 'spec', FlowDocument>>
  reason?: string
}

type FlowTime =
  | { kind: 'ready'; task: CloseTask; days?: number }
  | { kind: 'not-found' | 'ambiguous' | 'error'; reason: string }

interface ArchiveItem {
  source: string
  target: string
  expected: string
  exists: boolean
  copy: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function readTask(task: Record<string, unknown>, invalid: Error): CloseTask {
  if (task.found !== true || typeof task.id !== 'string' || typeof task.closeReady !== 'boolean'
    || !isRecord(task.documents) || (task.reason !== undefined && typeof task.reason !== 'string')) throw invalid
  const documents: CloseTask['documents'] = {}
  for (const [key, document] of Object.entries(task.documents)) {
    if (!isRecord(document) || typeof document.path !== 'string' || typeof document.hash !== 'string' || !HASH.test(document.hash)) {
      throw invalid
    }
    if (key === 'plan' || key === 'testPlan' || key === 'spec') {
      documents[key] = { path: document.path, hash: document.hash.toLowerCase() }
    }
  }
  return { id: task.id, closeReady: task.closeReady, documents, reason: task.reason }
}

function flowTime({ root, dir, run, gap }: { root: string; dir: string; run: Runner; gap?: number }): FlowTime {
  const args = [FLOW_CLI, 'time', '--step-dir', dir, ...(gap === undefined ? [] : ['--gap', String(gap)])]
  const reply = run(process.execPath, args, { cwd: root })
  const invalid = new Error('flow time вернул неожиданный ответ.')
  const record: unknown = (() => {
    try {
      return JSON.parse(reply.stdout)
    } catch {
      throw invalid
    }
  })()
  if (!isRecord(record) || !isRecord(record.task) || typeof record.task.found !== 'boolean') throw invalid
  if (reply.code === 0 && record.result === 'ok' && positive(record.days)) {
    return { kind: 'ready', task: readTask(record.task, invalid), days: record.days }
  }
  if (reply.code !== 1 || record.result !== 'blocked' || typeof record.reason !== 'string') throw invalid

  const { kind, reason, task } = record
  if (kind === 'no-data') return { kind: 'ready', task: readTask(task, invalid) }
  if (kind === 'not-found' || kind === 'ambiguous' || kind === 'error') return { kind, reason }
  throw invalid
}

function sourceInfo({ root, folder, path }: { root: string; folder: string; path: string }) {
  const source = resolve(root, path)
  if (isAbsolute(path) || path.split(/[\\/]/).includes('..') || !isInside(folder, source)) {
    throw new Error(`Путь ${path} выходит за пределы папки шага.`)
  }
  assertInside(root, dirname(source))
  const info = lstatSync(source, { throwIfNoEntry: false })
  if (info && (!info.isFile() || !isInside(realpathSync(folder), realpathSync(source)))) {
    throw new Error(`Файл ${path} должен быть обычным файлом в папке шага.`)
  }
  return { source, info }
}

function checkArchive(target: string, expected?: string): void {
  const check = verifyArchive(target, expected)
  if (!check.ok) throw new Error(check.reason ?? `Не проверена копия ${basename(target)}.`)
}

function prepareArchive({ root, folder, dest, path, name, hash }: {
  root: string
  folder: string
  dest: string
  path: string
  name: RegExp
  hash?: string
}): ArchiveItem {
  const file = basename(path)
  if (!name.test(file)) throw new Error(`Файл ${path} не соответствует имени документа для этого шага.`)

  const { source, info } = sourceInfo({ root, folder, path })
  const target = join(dest, file)
  if (!info) {
    checkArchive(target, hash)
    return { source, target, expected: hash ?? sha256(target), exists: false, copy: false }
  }
  if (info.size === 0) throw new Error(`Исходник ${file} пуст.`)
  const actual = sha256(source)
  if (hash !== undefined && hash !== actual) throw new Error(`Хеш исходника ${file} не равен ожидаемому.`)

  const expected = hash ?? actual
  const classification = classifyArchive(root, dest, file, expected)
  if (classification.state === 'conflict') throw new Error(classification.reason ?? `Конфликт архива для ${file}.`)
  return { source, target, expected, exists: true, copy: classification.state !== 'valid' }
}

function publishArchive({ root, dest, items, hooks }: {
  root: string
  dest: string
  items: ArchiveItem[]
  hooks?: CloseHooks
}): void {
  const created: string[] = []
  const missingDirs: string[] = []
  for (let dir = dest; dir !== root && !existsSync(dir); dir = dirname(dir)) missingDirs.push(dir)

  try {
    for (const [index, item] of items.filter(item => item.copy).entries()) {
      created.push(...archiveCopy(root, item.source, dest, item.expected, {
        failCopy: hooks?.failCopyOn === index + 1,
        failShaWrite: hooks?.failShaWrite,
        failBetweenRenames: hooks?.failBetweenRenames,
        mutateSource: hooks?.mutateSource ? () => appendFileSync(item.source, 'x') : undefined,
      }))
    }
  } catch (error) {
    for (const file of created) rmSync(file, { force: true })
    for (const dir of missingDirs) removeEmpty(dir)
    throw error
  }
}

function interrupt(hooks: CloseHooks | undefined, point: CloseHooks['failAfter']): void {
  if (hooks?.failAfter === point) throw new Error(`Имитация сбоя на этапе ${point}. Закрытие можно повторить.`)
}

export function closeStep(root: string, id: string, options: CloseOptions): CommandResponse<{
  actions: string[]
  actualDays: number
  archive: string[]
  estimate: Estimate | null
  removed?: string[]
  warnings?: string[]
}> {
  const { roadmap, noFlow, dryRun, run, gap, days, hooks, io } = options
  try {
    const located = locateStep(root, id, roadmap)
    if ('result' in located) return located
    const { ref, state, stateText, markdown, step } = located
    if (step.status === 'closed') return blocked(`Шаг ${id} уже закрыт.`)
    if (step.blockedBy?.length) return blocked(`Шаг ${id} ждёт: ${step.blockedBy.join(', ')}. Снимите ожидание: mark ${id} --roadmap ${ref.slug} --unblock.`)
    const prefix = `docs/${ref.slug}/steps/`
    const folderMatch = step.stepFolder && new RegExp(`^${escape(prefix)}([^/\\\\]+)\\/$`).exec(step.stepFolder)
    const folderName = folderMatch && folderMatch[1]
    if (!folderName || folderName === '.' || folderName === '..' || !step.stepFolder) {
      return blocked('stepFolder должен указывать на папку шага внутри роадмапа.')
    }
    const folder = resolve(root, step.stepFolder)
    assertInside(root, folder)
    if (days !== undefined && !positive(days)) return blocked('--days — положительное число дней.')
    if (gap !== undefined && !positive(gap)) return blocked('--gap — положительное число часов.')
    if (noFlow && (!days || step.status !== 'implemented')) {
      return blocked('С --no-flow укажите --days. Шаг должен иметь статус implemented.')
    }

    const time = noFlow ? undefined : flowTime({ root, dir: step.stepFolder.slice(0, -1), run, gap })
    if (time?.kind === 'not-found') {
      return blocked('Задача flow не найдена. Запустите команду там, где велась задача, либо передайте --no-flow.')
    }
    if (time && time.kind !== 'ready') return blocked(time.reason)
    const task = time?.task
    if (task && !task.closeReady) return blocked(task.reason ?? 'Задача flow не готова к закрытию шага.')
    const actualDays = days ?? time?.days
    if (actualDays === undefined) return needsInput('Нет данных о времени. Укажите --days <число>.')

    const dest = resolve(root, 'tmp/archive', ref.slug, folderName)
    assertInside(root, dest)
    const taskId = task?.id ?? (step.ticket && step.ticket !== 'TBD' ? step.ticket : step.id)
    const names = [
      { saved: step.planPath, document: task?.documents.plan, flag: '--plan', suffix: '' },
      { saved: step.testPlanPath, document: task?.documents.testPlan, flag: '--test-plan', suffix: '-tests' },
    ]
    const items: ArchiveItem[] = []
    for (const { saved, document, flag, suffix } of names) {
      if (task && saved && saved !== document?.path) {
        const command = `roadmap mark ${id} --roadmap ${ref.slug}`
        const correction = document
          ? `${command} --replace ${flag} ${document.path}`
          : suffix ? `${command} --clear test-plan` : 'Проверьте зарегистрированный во flow план.'
        return blocked(`Путь ${saved} расходится с flow (${document?.path ?? 'документа нет'}). ${correction}`)
      }
      const path = task ? document?.path : saved
      if (!path) continue
      const name = new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${escape(taskId)}-${escape(folderName)}${suffix}\\.md$`, 'i')
      items.push(prepareArchive({ root, folder, dest, path, name, hash: document?.hash }))
    }

    const parsed = parseRoadmap(markdown).steps.filter(candidate => candidate.id === id)
    if (parsed.length !== 1) return blocked(`В роадмапе должна быть ровно одна строка шага ${id}.`)
    const lines = markdown.split(/(\r?\n)/)
    const line = (parsed[0].line - 1) * 2
    lines[line] = lines[line].replace('- [ ]', '- [x]')
    step.status = 'closed'
    step.planPath = null
    step.testPlanPath = null
    if (step.estimate) step.estimate.actualDays = actualDays
    const rendered = lines.join('')

    const isolation = isolationPlan(run, root)
    const warning = isolation.warning
    const warnings = step.estimate ? [] : ['У шага нет оценки, калибровка пропущена.']
    // Последний шаг: роадмап удаляется в том же PR, поэтому состояние не пишется, а уходит вместе с остальными артефактами.
    const roadmapDir = `docs/${ref.slug}`
    const tree = state.steps.every(candidate => candidate.status === 'closed') ? workingFiles(root, roadmapDir) : undefined
    const archived = new Set(items.map(item => relative(root, item.source)))
    const foreign = tree?.files.filter(path => !archived.has(path) && !knownArtifact(path.slice(roadmapDir.length + 1))
      && !stepDocument.test(path.slice(roadmapDir.length + 1))) ?? []
    if (foreign.length) warnings.push(`Роадмап не удалён, посторонние файлы: ${foreign.join(', ')}. Удалите их и выполните finish <slug> после мержа.`)
    const sweep = tree && !foreign.length ? tree : undefined
    if (dryRun && warning) warnings.push(warning)
    const fromRoot = (path: string): string => relative(root, path)
    // Документы шагов уходят вместе с роадмапом, а в git их может не быть: до удаления каждый получает проверяемую копию.
    const designs = (sweep?.files ?? []).flatMap(path => {
      const [, stepName] = archived.has(path) ? [] : stepDocument.exec(path.slice(roadmapDir.length + 1)) ?? []
      const info = stepName ? lstatSync(join(root, path), { throwIfNoEntry: false }) : undefined
      if (!info?.isFile() || info.size === 0) return []
      const dir = resolve(root, 'tmp/archive', ref.slug, stepName)
      return [{ ...prepareArchive({ root, folder: resolve(root, roadmapDir, 'steps', stepName), dest: dir, path, name: /\.md$/ }), dir }]
    })
    const archive = [...items, ...designs].map(item => fromRoot(item.target))
    const actions = [
      ...[...items, ...designs].map(item => item.copy ? `Архивировать ${fromRoot(item.source)}` : `Использовать проверенный архив ${fromRoot(item.target)}`),
      `Отметить чекбокс шага ${id} и обновить оценку`,
      ...items.filter(item => item.exists).map(item => `Удалить ${fromRoot(item.source)}`),
      `Удалить папку ${fromRoot(folder)}, если она пуста`,
      ...(isolation.state === 'release' ? ['снять изоляцию (git sparse-checkout disable)'] : []),
      ...(sweep ? [`Удалить роадмап ${roadmapDir}: закрыт последний шаг`] : [`Записать состояние closed для шага ${id}`]),
    ]
    if (!dryRun) {
      publishArchive({ root, dest, items, hooks })
      for (const design of designs) publishArchive({ root, dest: design.dir, items: [design] })
      interrupt(hooks, 'copy')
      if (rendered !== markdown) {
        hooks?.beforeWrite?.(ref.roadmapFile)
        writeIfUnchanged(ref.roadmapFile, markdown, rendered, io)
      }
      interrupt(hooks, 'checkbox')
      for (const [index, item] of items.entries()) {
        assertInside(root, dest)
        checkArchive(item.target, item.expected)
        const { info } = sourceInfo({ root, folder, path: fromRoot(item.source) })
        if (info) {
          if (sha256(item.source) !== item.expected) throw new Error(`Исходник ${fromRoot(item.source)} изменился после архивации.`)
          rmSync(item.source)
        }
        interrupt(hooks, index === 0 ? 'plan-1' : 'plan-2')
      }
      assertInside(root, folder)
      if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) removeEmpty(folder)
      const released = releaseIsolation(run, root, isolation)
      if (released.warning) warnings.push(released.warning)
      interrupt(hooks, 'isolation')
      if (sweep) {
        for (const other of state.steps) {
          if (other.id === id || !other.stepFolder) continue
          const reason = forget({ root, run, dir: other.stepFolder.replace(/\/+$/, ''), check: false })
          if (reason !== undefined) warnings.push(`${other.stepFolder}: ${reason}`)
        }
        for (const path of sweep.files) rmSync(join(root, path), { force: true })
        for (const path of sweep.dirs) removeEmpty(join(root, path))
      } else {
        hooks?.beforeWrite?.(ref.stateFile)
        writeIfUnchanged(ref.stateFile, stateText, updateStateText(stateText, state), io)
      }
    }

    const estimate = step.estimate ? { manual: step.estimate.manual, agent: step.estimate.agent } : null
    return ok({ actions, actualDays, archive, estimate, ...(sweep ? { removed: sweep.files } : {}), ...(warnings.length ? { warnings } : {}) })
  } catch (error) {
    return blocked(errorMessage(error))
  }
}
