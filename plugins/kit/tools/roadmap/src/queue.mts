import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseRoadmap } from './parse.mts'
import { listRoadmaps } from './roadmaps.mts'
import { writeFileAtomic } from './state.mts'
import { blocked, needsInput, ok } from './types.mts'
import type { Blocked } from './types.mts'

const STATE_PATH = 'tmp/reports/batch-plan-queue.json'
const LEGACY_PATH = 'tmp/reports/batch-plan-queue.md'
const BATCH = 3

export const QUEUE_MODES = ['writing-plans', 'brainstorming', 'design-only'] as const
type Mode = typeof QUEUE_MODES[number]
type TaskStatus = 'queued' | 'drafted' | 'ready-for-validation' | 'validated' | 'blocked'

// Какие статусы можно получить из текущего; validated достижим только после показа.
const NEXT: Record<TaskStatus, TaskStatus[]> = {
  queued: ['drafted', 'ready-for-validation', 'blocked'],
  drafted: ['ready-for-validation', 'blocked'],
  'ready-for-validation': ['validated', 'drafted', 'blocked'],
  blocked: ['queued'],
  validated: [],
}

interface Task { id: string; title: string; mode: Mode; status: TaskStatus; folder?: string; draft?: string; target?: string; reason?: string }
interface Question { number: number; task: string; question: string; assumption: string; context?: string; answer?: string }
interface Queue { source: string; mode: Mode; tasks: Task[]; questions: Question[] }

const load = (root: string): Queue | Blocked | undefined => {
  const file = join(root, STATE_PATH)
  if (!existsSync(file)) return undefined
  try {
    const queue = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof queue?.source === 'string' && Array.isArray(queue.tasks) && Array.isArray(queue.questions)) return queue
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return blocked(`Состояние очереди повреждено: ${file}. Исправьте или удалите файл вручную.`)
}

const save = (root: string, queue: Queue): void => {
  const file = join(root, STATE_PATH)
  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, `${JSON.stringify(queue, null, 2)}\n`)
}

// Переходы и вопросы отвечают коротко: полная очередь в каждом ответе занимала бы контекст агента.
const brief = (queue: Queue) => {
  const counts: Partial<Record<TaskStatus, number>> = {}
  for (const task of queue.tasks) counts[task.status] = (counts[task.status] ?? 0) + 1
  return { source: queue.source, counts }
}

const archive = (root: string, rel: string): void => {
  if (!existsSync(join(root, rel))) return
  let target = `${rel}.old`
  for (let copy = 2; existsSync(join(root, target)); copy += 1) target = `${rel}.old.${copy}`
  renameSync(join(root, rel), join(root, target))
}

function sourceTasks(root: string, slug: string | undefined, list: string | undefined): { source: string; tasks: { id: string; title: string }[] } | Blocked {
  if (list) {
    const ids = list.split(',').map(id => id.trim()).filter(Boolean)
    return { source: `list:${ids.join(',')}`, tasks: ids.map(id => ({ id, title: id })) }
  }
  const ref = slug ? listRoadmaps(root, slug)[0] : undefined
  if (!ref) return blocked(slug ? `Роадмап ${slug} не найден.` : 'Укажите слаг роадмапа или --list <id,id>.')
  const open = parseRoadmap(readFileSync(ref.roadmapFile, 'utf8')).steps.filter(step => !step.checked)
  return { source: `roadmap:${ref.slug}`, tasks: open.map(({ id, title }) => ({ id, title })) }
}

export interface InitOptions { list?: string; mode?: string; newSteps?: string; exclude?: string; replace?: boolean }

export function initQueue(root: string, slug: string | undefined, options: InitOptions) {
  const current = load(root)
  if (current && 'result' in current) return current
  const wanted = sourceTasks(root, slug, options.list)
  if ('result' in wanted) return wanted
  const mode = QUEUE_MODES.find(candidate => candidate === (options.mode ?? current?.mode ?? 'writing-plans'))
  if (!mode) return blocked(`--mode принимает: ${QUEUE_MODES.join(', ')}.`)
  const excluded = options.exclude?.split(',').map(id => id.trim()) ?? []
  const fresh = wanted.tasks.filter(task => !excluded.includes(task.id))
    .map(task => ({ ...task, mode, status: 'queued' as const }))

  if (current?.source === wanted.source) {
    const added = fresh.filter(task => !current.tasks.some(known => known.id === task.id))
    // Шаги, закрытые или убранные из роадмапа: сами не удаляются, но без drop очередь не закончится.
    const stale = current.tasks.filter(task => task.status !== 'validated' && !wanted.tasks.some(step => step.id === task.id)).map(task => task.id)
    if (!added.length || options.newSteps === 'skip') return ok({ queue: current, stale })
    if (options.newSteps !== 'add') {
      return needsInput(`В источнике есть новые шаги: ${added.map(task => task.id).join(', ')}. Добавить их в очередь (--new-steps add|skip)?`, ['add', 'skip'])
    }
    const queue = { ...current, tasks: [...current.tasks, ...added] }
    save(root, queue)
    return ok({ queue, stale })
  }

  if (current && !options.replace) {
    return needsInput(`Есть незавершённая очередь другого источника (${current.source}). Продолжить её (queue status) или отложить и начать новую (--replace)?`, ['resume', 'replace'])
  }
  if (!current && existsSync(join(root, LEGACY_PATH)) && !options.replace) {
    return needsInput(`Найдена очередь старого формата ${LEGACY_PATH}, она не переносится. Доделать её вручную или отложить и начать новую (--replace)?`, ['keep', 'replace'])
  }
  if (!fresh.length) return blocked(`В источнике ${wanted.source} нет открытых шагов.`)

  archive(root, current ? STATE_PATH : LEGACY_PATH)
  const queue: Queue = { source: wanted.source, mode, tasks: fresh, questions: [] }
  save(root, queue)
  return ok({ queue })
}

function open(root: string): Queue | Blocked {
  const legacy = existsSync(join(root, LEGACY_PATH))
    ? ` Есть очередь старого формата ${LEGACY_PATH}: она не переносится, прочитайте её и решите с пользователем.`
    : ''
  return load(root) ?? blocked(`Очереди нет. Создайте её: queue init <слаг> или queue init --list <id,id>.${legacy}`)
}

export function showQueue(root: string) {
  const queue = open(root)
  return 'result' in queue ? queue : ok({ queue })
}

export function nextBatch(root: string) {
  const queue = open(root)
  if ('result' in queue) return queue
  const batch = queue.tasks.filter(task => task.status === 'ready-for-validation').slice(0, BATCH)
  return ok({ ...brief(queue), batch })
}

export interface SetOptions { status?: string; draft?: string; target?: string; folder?: string; mode?: string; reason?: string }

export function setTask(root: string, id: string, options: SetOptions) {
  const queue = open(root)
  if ('result' in queue) return queue
  const task = queue.tasks.find(candidate => candidate.id === id)
  if (!task) return blocked(`Задачи ${id} в очереди нет.`)
  const status = options.status as TaskStatus | undefined
  if (status && !NEXT[task.status].includes(status)) {
    return blocked(`Переход ${task.status} → ${status} недопустим. Из ${task.status} можно: ${NEXT[task.status].join(', ') || 'никуда'}.`)
  }
  const mode = QUEUE_MODES.find(candidate => candidate === (options.mode ?? task.mode))
  if (!mode) return blocked(`--mode принимает: ${QUEUE_MODES.join(', ')}.`)
  const updated: Task = {
    ...task,
    mode,
    status: status ?? task.status,
    draft: options.draft ?? task.draft,
    target: options.target ?? task.target,
    folder: options.folder ?? task.folder,
    reason: status === 'blocked' ? options.reason : status ? undefined : task.reason,
  }
  if (status === 'blocked' && !updated.reason) return blocked('Для blocked укажите причину: --reason "…".')
  if (status === 'ready-for-validation') {
    const unanswered = queue.questions.filter(question => question.task === id && question.answer === undefined)
    if (unanswered.length) return blocked(`У задачи ${id} есть вопросы без ответа: ${unanswered.map(question => question.number).join(', ')}. Сначала queue answer.`)
    if (!updated.draft || !updated.target) return blocked('Укажите черновик и целевой файл: --draft и --target.')
  }

  const tasks = queue.tasks.map(candidate => candidate.id === id ? updated : candidate)
  return store(root, { ...queue, tasks }, updated)
}

// Очередь без несогласованных задач своё отработала.
function store(root: string, queue: Queue, task: Task) {
  if (queue.tasks.every(candidate => candidate.status === 'validated')) {
    rmSync(join(root, STATE_PATH))
    return ok({ ...brief(queue), task, finished: true })
  }
  save(root, queue)
  return ok({ ...brief(queue), task })
}

export function dropTask(root: string, id: string) {
  const queue = open(root)
  if ('result' in queue) return queue
  const task = queue.tasks.find(candidate => candidate.id === id)
  if (!task) return blocked(`Задачи ${id} в очереди нет.`)
  return store(root, {
    ...queue,
    tasks: queue.tasks.filter(candidate => candidate !== task),
    questions: queue.questions.filter(question => question.task !== id),
  }, task)
}

export function askQuestion(root: string, id: string, options: { question?: string; assumption?: string; context?: string }) {
  const queue = open(root)
  if ('result' in queue) return queue
  const task = queue.tasks.find(candidate => candidate.id === id)
  if (!task || task.status === 'validated') return blocked(`Задачи ${id} в очереди нет или она уже согласована.`)
  if (!options.question || !options.assumption) return blocked('Укажите --question и --assumption.')
  const question: Question = { number: queue.questions.length + 1, task: id, question: options.question, assumption: options.assumption, context: options.context }
  const tasks = queue.tasks.map(candidate => candidate.id === id && candidate.status === 'ready-for-validation'
    ? { ...candidate, status: 'drafted' as const }
    : candidate)
  const updated = { ...queue, tasks, questions: [...queue.questions, question] }
  save(root, updated)
  return ok({ ...brief(updated), question })
}

export function answerQuestion(root: string, number: string, answer: string | undefined) {
  const queue = open(root)
  if ('result' in queue) return queue
  if (!answer) return blocked('Укажите --answer.')
  const found = queue.questions.find(question => String(question.number) === number)
  if (!found) return blocked(`Вопроса ${number} нет.`)
  const question = { ...found, answer }
  const updated = { ...queue, questions: queue.questions.map(candidate => candidate === found ? question : candidate) }
  save(root, updated)
  return ok({ ...brief(updated), question })
}
