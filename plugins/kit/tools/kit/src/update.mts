import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, join, resolve, sep } from 'node:path'
import {
  SUBMODULE, UpdateBlocked, claudePlugins, codexPlugins,
  readText, resolveAgents, saveAgents, usesPrettier, validateAgentConfig,
} from './update-config.mts'
import { AGENTS, type Agent, type RegistryEntry } from './types.mts'
import { loadRegistry } from './registry.mts'
import { bootstrapSteps, buildPlan, channelArtifactPaths, channelSteps, stackFor } from './install/plan.mts'
import { ownedId } from './install/report.mts'
import { runSteps, type ExecResult } from './install/execute.mts'
import { applyArtifacts } from './install/apply.mts'
import type { Step as CmdStep } from './install/plan.mts'
import { readExisting } from './install/io.mts'
import { previewUpdate, renderPreviewText, workflowOf, type PreviewReport } from './update-preview.mts'
import { appendAfter, rollback, writeBefore, type RollbackReport } from './update-rollback.mts'

export type RunResult = { code: number; stdout: string; stderr: string }
export type Runner = {
  run(command: string, args: string[], cwd: string, options?: { input?: string; timeout?: number; readOnly?: boolean }): RunResult
  has(command: string): boolean
}
export type UpdateOptions = { cwd: string; text: boolean; agents?: string; fromSha?: string; preview?: boolean; rollback?: boolean }
export type Step = {
  id: string
  status: 'ok' | 'skipped' | 'failed'
  reason?: string
  output?: string
  warnings?: string[]
}
export type ReportComponent = { id: string; channel: Agent; status: 'updated' | 'skipped' | 'failed'; reason?: string; fix?: string }
export type UpdateReport = {
  result: 'ok' | 'failed' | 'blocked' | 'needs-input'
  reason?: string
  question?: string
  agents?: { id: Agent; selected: boolean }[]
  submodule?: { before: string; after: string }
  steps: Step[]
  addedPlugins: string[]
  changedFiles: string[]
  restartRequired: boolean
  // C5: обогащение отчёта (аддитивно; старые поля — контракт)
  components?: ReportComponent[]
  componentsNote?: string
  workflow?: { significant: string[]; rewritten?: boolean; note?: string }
  remaining?: string[]
  restartAgents?: Agent[]
}
type Plan = {
  id: string
  skip?: string
  note?: string
  restart?: boolean
  // выполняется перед командами; сбой даёт только предупреждение
  prepare?: string[]
  commands: () => string[][]
  // C5: канал-планы исполняются install-машиной (per-command ExecResult[] c атрибуцией);
  // при заданном транспорте prepare/commands не используются (`execute` для такого плана не зовётся).
  transport?: () => CmdStep[]
}

const CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const
const QUESTION = 'Для каких агентов ставить кит? По умолчанию для всех: отметьте, кого исключить.'

function executable(command: string): boolean {
  const candidates = command.includes(sep) ? [command]
    : (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).map(dir => resolve(dir, command))
  return candidates.some(path => {
    try {
      if (!statSync(path).isFile()) return false
      accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
}

function readOnlyInvocation(command: string, args: string[], cwd: string): string[] | undefined {
  // Разрешаем запись только в устройства /dev: CLI (git, node) открывают /dev/null на чтение-запись при старте,
  // и без этого любая изолированная команда падает, не выполнившись.
  if (process.platform === 'darwin') {
    return ['/usr/bin/sandbox-exec', '-p', '(version 1) (allow default) (deny file-write*) (allow file-write* (subpath "/dev")) (deny network*)', command, ...args]
  }
  if (process.platform === 'linux') {
    return ['bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--die-with-parent', '--chdir', cwd, '--', command, ...args]
  }
}

export const systemRunner: Runner = {
  run(command, args, cwd, options) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    const invocation = options?.readOnly ? readOnlyInvocation(command, args, cwd) : [command, ...args]
    if (!invocation) return { code: 1, stdout: '', stderr: 'изоляция запуска недоступна на этой ОС' }
    const [program, ...argv] = invocation
    const r = spawnSync(program, argv, {
      cwd, env, encoding: 'utf8', input: options?.input ?? '', timeout: options?.timeout, maxBuffer: 16 * 1024 * 1024,
    })
    const reason = r.error?.message || r.stderr || ''
    const stderr = options?.readOnly && (r.error?.code === 'ENOENT' || /^(bwrap|sandbox-exec):/m.test(reason))
      ? `не удалось запустить изолированную команду: ${reason}`
      : reason
    return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr }
  },
  has: executable,
}

const finishRollback = (r: RollbackReport, text: boolean, code: 0 | 1 | 2): { code: 0 | 1 | 2; stdout: string; stderr: string } => ({
  code, stdout: text ? renderRollbackText(r) : `${JSON.stringify(r, null, 2)}\n`, stderr: '',
})
function renderRollbackText(r: RollbackReport): string { // минимальный рендер (полировка — Task 5)
  const lines = [`результат: ${r.result}${r.preview ? ' (план, без применения)' : ''}`]
  if (r.reason) lines.push(r.reason)
  if (r.beforeSha) lines.push(`подоткатно: ${r.beforeSha} (после прогона ${r.afterSha ?? '?'})`)
  if (r.plan.unsupported.length) lines.push('не поддерживается (до отката):', ...r.plan.unsupported.map(x => `  - ${x}`))
  for (const b of r.boundaries) lines.push(`  ${b.kind}${b.path ? ' ' + b.path : ''}: ${b.status}${b.reason ? ` (${b.reason})` : ''}`)
  if (r.remaining.length) lines.push('осталось сделать:', ...r.remaining.map(x => `  - ${x}`))
  return `${lines.join('\n')}\n`
}

const finishPreview = (r: PreviewReport, text: boolean): { code: 0 | 1 | 2; stdout: string; stderr: string } => ({
  code: r.result === 'blocked' ? 2 : 0,
  stdout: text ? renderPreviewText(r) : `${JSON.stringify(r, null, 2)}\n`,
  stderr: '',
})

function report(result: UpdateReport['result'], extra: Partial<UpdateReport> = {}): UpdateReport {
  return { result, steps: [], addedPlugins: [], changedFiles: [], restartRequired: false, ...extra }
}

function execute(plan: Plan, runner: Runner, root: string): Step {
  const { id } = plan
  if (plan.skip) return { id, status: 'skipped', reason: plan.skip }
  const output: string[] = []
  const warnings: string[] = []
  const done = (status: 'ok' | 'failed', reason?: string): Step =>
    ({ id, status, reason, output: output.filter(Boolean).join('\n'), warnings })
  const failures: string[] = []
  const run = ([command, ...args]: string[], required: boolean) => {
    const r = runner.run(command, args, root)
    output.push(r.stdout.trim())
    if (r.code !== 0 && required) {
      output.push(r.stderr.trim())
      failures.push(`${[command, ...args].join(' ')}: код ${r.code}`)
    } else warnings.push(...r.stderr.split('\n').filter(line => line.trim()))
  }
  try {
    const commands = plan.commands()
    if (!commands.length) return { id, status: 'skipped', reason: 'все плагины отключены' }
    if (plan.prepare) run(plan.prepare, false)
    // сбой одной команды не отменяет остальные: они не зависят друг от друга
    for (const command of commands) run(command, true)
  } catch (error) {
    return done('failed', (error as Error).message)
  }
  return failures.length ? done('failed', failures.join('; ')) : done('ok', plan.note)
}

// C5: агрегатный Step канала выводится из per-command результатов (лексика `execute` байтово:
// reason — `${argv}: код ${N}` через '; ', output — интерливинг stdout всех + stderr упавших, ключ всегда,
// warnings — stderr успешных + warned-prepare). Marketplace-шаг — аналог prepare: вне классификации статуса.
function aggregateStep(id: string, results: ExecResult[]): Step {
  const isMarketplace = (c: string): boolean => /\bplugin marketplace (update|upgrade)\b/.test(c)
  const plugins = results.filter(x => !isMarketplace(x.command))
  const failed = plugins.filter(x => x.status === 'failed')
  const status: Step['status'] = failed.length ? 'failed'
    : plugins.length === 0 || plugins.every(x => x.status === 'skipped') ? 'skipped' : 'ok'
  const reason = failed.length ? failed.map(x => `${x.command}: ${x.reason ?? ''}`.trim()).join('; ') : undefined
  const output = results
    .flatMap(x => [x.stdout?.trim() ?? '', x.status === 'failed' ? x.stderr?.trim() ?? '' : ''])
    .filter(Boolean).join('\n')
  const warnings = results.filter(x => x.status === 'ok' || x.status === 'warned').flatMap(x => x.warnings ?? [])
  return { id, status, reason, output, warnings }
}

// C5: строки компонентов выбранных каналов. Область — buildPlan.components (installed/disabled); статусы:
// failed/updated — из per-command атрибуции (ownedId C3), иначе файл-фаза на канал-уровне (проекции адаптеров
// канала ∩ written); disabled → skipped. Компоненты невыбранных каналов строк не получают вовсе.
function componentRows(
  components: { id: string; channel: Agent; status: string }[],
  results: ExecResult[], written: Set<string>, channelFiles: Map<Agent, Set<string>>,
): ReportComponent[] {
  const okKeys = new Set<string>(); const failedMap = new Map<string, ExecResult>()
  for (const x of results) {
    const channel = x.command.split(' ')[0] as Agent
    const id = ownedId(x.command)
    if (!id || (channel !== 'claude' && channel !== 'codex')) continue
    const key = `${channel}:${id}`
    if (x.status === 'failed') failedMap.set(key, x)
    else if (x.status === 'ok') okKeys.add(key)
  }
  const rows: ReportComponent[] = []
  for (const c of components) {
    if (c.status === 'disabled') { rows.push({ id: c.id, channel: c.channel, status: 'skipped' }); continue }
    if (c.status !== 'installed') continue // no-artifacts — вне области отчёта
    const failed = failedMap.get(`${c.channel}:${c.id}`)
    if (failed) { rows.push({ id: c.id, channel: c.channel, status: 'failed', reason: failed.reason, fix: `kit install ${c.id} --agents ${c.channel}` }); continue }
    if (okKeys.has(`${c.channel}:${c.id}`)) { rows.push({ id: c.id, channel: c.channel, status: 'updated' }); continue }
    // файловая фаза — fallback, ровно для строк без CLI-атрибуции (дублей каналов:компонентов не эмитим)
    const files = channelFiles.get(c.channel)
    rows.push({ id: c.id, channel: c.channel, status: files && [...files].some(p => written.has(p)) ? 'updated' : 'skipped' })
  }
  return rows
}

// skip-канал (агент не выбран / CLI нет / все отключены) — прежняя форма скачка `execute` без git/CLI-вызовов.
function runChannel(plan: Plan, runner: Runner, root: string): { step: Step; results: ExecResult[] } {
  if (plan.skip) return { step: { id: plan.id, status: 'skipped', reason: plan.skip }, results: [] }
  const results = runSteps(plan.transport!(), root, runner)
  return { step: aggregateStep(plan.id, results), results }
}

// `existing` — СНИМОК конфига проекта ДО записи файлов (чтобы install/update различались по фактическому состоянию).
// Файловая фаза (applyArtifacts) пишется ДО шагов, но `states` берём из снимка: newly-required id (не было в
// enabledPlugins/config) → `plugin install`; уже включённый → `plugin update` (без `--scope`, update.mts:142).
function stepPlans(root: string, agents: Agent[], runner: Runner, entries: RegistryEntry[], existing: Record<string, string>): Plan[] {
  const on = (agent: Agent) => agents.includes(agent)
  const unless = (agent: Agent) => on(agent) ? undefined : `агент ${agent} не выбран`
  const sh = (script: string, ...args: string[]) => ['bash', join(root, SUBMODULE, script), ...args]
  const claude = on('claude') && runner.has('claude')
  const codex = on('codex') && runner.has('codex')
  const flags = on('codex') ? ['--codex'] : []
  // C5: argv канала целиком (marketplace-шаг первым) — транспорт install-машины. Пустой список плагин-команд
  // (после marketplace) → skip 'все плагины отключены' ДО любого argv (прежний порядок `execute`: проверка
  // пустоты была перед prepare — marketplace на disabled-канале не запускается).
  const chan = (agent: 'claude' | 'codex', cli: boolean): CmdStep[] => !cli ? []
    : channelSteps(entries, agent, existing, 'update', stackFor(agent, entries, entries, [], existing))
      .filter(s => s.argv[0] === 'bash' || runner.has(s.argv[0]))
  const claudeSteps = chan('claude', claude)
  const codexSteps = chan('codex', codex)

  return [
    { id: 'agents-md', skip: unless('codex'), commands: () => [sh('rules/build-agents-md.sh')] },
    {
      id: 'claude-plugins',
      restart: true,
      // выбор агента → нет шага; агент выбран, но CLI нет → skip с причиной (merge уже сделан файловой фазой).
      skip: unless('claude') ?? (claude ? (claudeSteps.length > 1 ? undefined : 'все плагины отключены') : 'CLI claude не найден: обновление marketplace и плагинов пропущено'),
      transport: () => claudeSteps,
      commands: () => [],
    },
    {
      id: 'codex-plugins',
      restart: true,
      skip: unless('codex') ?? (codex ? (codexSteps.length > 1 ? undefined : 'все плагины отключены') : 'CLI codex не найден: обновление marketplace пропущено'),
      transport: () => codexSteps,
      commands: () => [],
    },
    {
      id: 'opencode',
      skip: unless('opencode'),
      // НЕ []: иначе execute() даст `skipped 'все плагины отключены'`; конфигурация opencode.jsonc/AGENTS.md
      // уже сделана файловой фазой, шаг лишь перегенерирует AGENTS.md (совместимо с build-agents-md.sh).
      commands: () => [sh('rules/build-agents-md.sh')],
    },
    {
      id: 'hooks',
      // только `rules/hooks/*` из bootstrap-набора 'update' (без install-hook/migrate).
      // Сохраняем прежний гейт: `kit-sync`/`flow-guard` ставятся только при выбранном claude|codex
      // (opencode-только прогоны не трогают git-хуки репозитория); `pre-push` — всегда. Ре-корним путь к root,
      // чтобы записанные команды совпали с прежним `sh()` (`bash rules/hooks/...`).
      commands: () => {
        const guard = on('claude') || on('codex')
        return bootstrapSteps('update', agents).filter(s => s.argv[1]?.includes('rules/hooks/'))
          .filter(s => guard || s.argv[1].includes('install-pre-push.sh'))
          .map(s => ['bash', join(root, s.argv[1]), ...s.argv.slice(2)])
      },
    },
    {
      id: 'dependencies',
      skip: unless('claude') ?? (claude ? undefined : 'CLI claude не найден'),
      commands: () => [sh('dependencies/install.sh', '--update')],
    },
    { id: 'dev-conventions', commands: () => [sh('defaults/install-dev-conventions.sh')] },
  ]
}

// строится после остальных шагов: сравнивает AGENTS.md с тем, что было до них
function formatPlan(root: string, agentsMdBefore: string): Plan {
  return {
    id: 'format',
    skip: readText(root, 'AGENTS.md') === agentsMdBefore ? 'AGENTS.md не изменён'
      : usesPrettier(root) ? undefined : 'проект не использует Prettier',
    commands: () => [['npx', '--no-install', 'prettier', '--write', 'AGENTS.md']],
  }
}

function pluginIds(root: string): string[] {
  return [...new Set([...Object.keys(claudePlugins(root)), ...Object.keys(codexPlugins(root))])]
}

// C5: разбор применённого диапазона. old-объект читается ПОСЛЕ применения (в отчёте он нужен только для
// контекста истории); недоступен (shallow/128) — note, остальной отчёт живой (семантика C4 U9).
function updateWorkflow(root: string, kit: string, before: string, after: string, runner: Runner): NonNullable<UpdateReport['workflow']> {
  if (!before) return { significant: [], note: 'история недоступна (old-объект не читается)' } // argv `show :path` резолвится по индексу — не пустой base
  const probe = runner.run('git', ['-C', kit, 'show', `${before}:registry/components.json`], root)
  if (probe.code !== 0) return { significant: [], note: 'история недоступна (old-объект не читается)' }
  return workflowOf(before, after, (...args) => runner.run('git', ['-C', kit, ...args], root))
}

function apply(root: string, agents: Agent[], before: string, after: string, runner: Runner): UpdateReport {
  const known = pluginIds(root)
  const agentsMd = readText(root, 'AGENTS.md')
  const steps: Step[] = [{ id: 'submodule', status: 'ok' }]
  let restartRequired = false
  const restartAgents: Agent[] = // C5: каналы restart-планов с успехом (AGENTS-порядок). Новая производная отчёта.
    []
  // файловая фаза install-машины: та же запись конфигурации, что делали обёртки (merge-скрипты).
  const registry = loadRegistry(join(root, SUBMODULE))
  if (!registry.ok) throw new UpdateBlocked(`update: ${registry.message}`)
  const entries = registry.entries as RegistryEntry[]
  const existing = readExisting(root) // снимок ДО записи — для install/update-различия в channelSteps
  const planFile = buildPlan(entries, agents, existing) // ОДИН пересчёт: артефакты + components (риск-реестр 6)
  // Файловая атрибуция по каналам — проекции install-машины (те же, что у buildPlan; без subset — для цепочки правил не обогащаем).
  const channelFiles = channelArtifactPaths(entries, agents, existing)
  const written = new Set<string>()
  try { for (const p of applyArtifacts(root, planFile.artifacts).written) written.add(p) }
  catch (error) { steps.push({ id: 'apply', status: 'failed', reason: (error as Error).message }) }
  const allResults: ExecResult[] = [] // C5: per-command атрибуция каналов для `components` (Task 2)
  for (const plan of stepPlans(root, agents, runner, entries, existing)) {
    const { step, results } = plan.transport ? runChannel(plan, runner, root) : { step: execute(plan, runner, root), results: [] as ExecResult[] }
    steps.push(step)
    allResults.push(...results)
    if (plan.restart && step.status === 'ok') {
      restartRequired = true
      const agent: 'claude' | 'codex' | undefined = plan.id === 'claude-plugins' ? 'claude' : plan.id === 'codex-plugins' ? 'codex' : undefined
      if (agent && !restartAgents.includes(agent)) restartAgents.push(agent)
    }
  }
  steps.push(execute(formatPlan(root, agentsMd), runner, root))
  // RE-apply по ПЕРЕЧИТАННЫМ артефактам: exec (`marketplace add`) мог стереть autoUpdate — идемпотентная
  // повторная запись возвращает его (паттерн install.mts:49 / install-mods.sh:64-66).
  try { for (const p of applyArtifacts(root, buildPlan(entries, agents, readExisting(root)).artifacts).written) written.add(p) } catch { /* re-apply best-effort */ }
  try { appendAfter(root, before, after) } catch { /* журнал best-effort (C6 R1); финальные байты сняты ПОСЛЕ re-apply */ }
  const components = componentRows(planFile.components, allResults, written, channelFiles)
  // componentsNote — защитное: канал-планы не исполнялись И файловых записей нет → строк физически не из чего.
  const componentsNote = components.length === 0 && allResults.length === 0 && written.size === 0
    ? 'Ни один канал-план не выполнялся; компоненты не формировались' : undefined
  const status = runner.run('git', ['status', '--short'], root).stdout
  return report(steps.some(step => step.status === 'failed') ? 'failed' : 'ok', {
    submodule: { before, after },
    steps,
    addedPlugins: pluginIds(root).filter(id => !known.includes(id)),
    changedFiles: status.split('\n').filter(Boolean),
    restartRequired,
    components,
    ...(componentsNote ? { componentsNote } : {}),
    restartAgents,
    workflow: updateWorkflow(root, join(root, SUBMODULE), before, after, runner),
    remaining: components.filter(c => c.status === 'failed').map(c => c.fix!),
  })
}

export function renderUpdateText(r: UpdateReport): string {
  const lines = [`результат: ${r.result}`]
  if (r.reason) lines.push(r.reason)
  if (r.question) lines.push(r.question, ...(r.agents ?? []).map(agent => `[x] ${agent.id}`))
  if (r.submodule) lines.push(`submodule: ${r.submodule.before || 'нет'} → ${r.submodule.after}`)
  for (const step of r.steps) {
    lines.push(`${step.id}: ${step.status}${step.reason ? ` (${step.reason})` : ''}`)
    for (const warning of step.warnings ?? []) lines.push(`  ! ${warning}`)
    if (step.status === 'failed' && step.output) lines.push(step.output)
  }
  if (r.components) {
    if (r.components.length === 0 && r.componentsNote) lines.push('обновлений не было')
    else {
      const row = (c: ReportComponent) => `${c.id} (${c.channel})`
      lines.push('компоненты:')
      const upd = r.components.filter(c => c.status === 'updated')
      const ski = r.components.filter(c => c.status === 'skipped')
      const fai = r.components.filter(c => c.status === 'failed')
      if (upd.length) lines.push(`  обновлено: ${upd.map(row).join(', ')}`)
      if (ski.length) lines.push(`  пропущено: ${ski.map(row).join(', ')}`)
      if (fai.length) for (const c of fai) lines.push(`  не удалось: ${row(c)}${c.fix ? ` — ${c.fix}` : ''}`)
    }
  }
  if (r.workflow && (r.workflow.significant.length || r.workflow.note || r.workflow.rewritten)) {
    lines.push('правила и workflow:')
    const cap = 5
    for (const subject of r.workflow.significant.slice(0, cap)) lines.push(`  - ${subject}`)
    if (r.workflow.significant.length > cap) lines.push(`  - …и ещё ${r.workflow.significant.length - cap}`)
    if (r.workflow.rewritten) lines.push('  (история переписана)')
    if (r.workflow.note) lines.push(`  ${r.workflow.note}`)
  }
  if (r.addedPlugins.length) lines.push(`добавлены плагины: ${r.addedPlugins.join(', ')}`)
  if (r.changedFiles.length) lines.push('изменённые файлы:', ...r.changedFiles)
  // дедуп (U8): починка уже напечатана в failed-строке компонентов — повторно не выводим; секция — только для nondup.
  if (r.remaining?.length) {
    const printed = new Set((r.components ?? []).map(c => c.fix).filter(Boolean) as string[])
    const extra = r.remaining.filter(x => !printed.has(x))
    if (extra.length) lines.push('осталось сделать:', ...extra.map(x => `  - ${x}`))
  }
  if (r.restartAgents?.length) lines.push(`Перезапустите: ${r.restartAgents.join(', ')}`)
  else if (r.restartRequired) lines.push('перезапустите агента, чтобы загрузить плагины')
  return `${lines.join('\n')}\n`
}

export function update(options: UpdateOptions, runner: Runner): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  const finish = (r: UpdateReport) => ({
    code: CODES[r.result],
    stdout: options.text ? renderUpdateText(r) : `${JSON.stringify(r, null, 2)}\n`,
    stderr: '',
  })
  try {
    // C4: --preview не входит в контракт re-exec и не доходит до git
    if (options.preview && options.fromSha !== undefined) {
      return finishPreview({ result: 'blocked', reason: '--preview несовместим с --from-sha (контракт re-exec); применение не начиналось' }, options.text)
    }
    // C6: combo-reject ДО первого git-вызова (контракт re-exec; U11)
    if (options.rollback && options.fromSha !== undefined) {
      return finishRollback({ result: 'blocked', reason: '--rollback несовместим с --from-sha (контракт re-exec); откат не начинался', plan: { unsupported: [], affected: [] }, boundaries: [], remaining: [] }, options.text, 2)
    }
    const rollbackBlocked = (reason: string) => finishRollback(
      { result: 'blocked', reason: `${reason}; откат не начинался; вручную: git -C ${SUBMODULE} checkout <sha> и kit install`, plan: { unsupported: [], affected: [] }, boundaries: [], remaining: [] }, options.text, 2)
    const top = runner.run('git', ['rev-parse', '--show-toplevel'], options.cwd)
    if (top.code !== 0) { if (options.rollback) return rollbackBlocked('это не git-репозиторий'); throw new UpdateBlocked('это не git-репозиторий') }
    const root = top.stdout.trim()
    const kit = join(root, SUBMODULE)
    if (!existsSync(kit)) { if (options.rollback) return rollbackBlocked(`проект не использует ai-dev-kit: нет ${SUBMODULE}`); throw new UpdateBlocked(`проект не использует ai-dev-kit: нет ${SUBMODULE}`) }
    // C6: rollback-ветка — до сетевого preview (offline-инвариант) и до выборов агентов (агенты из журнала)
    if (options.rollback) {
      const { report, code } = rollback(root, runner, { preview: Boolean(options.preview) })
      return finishRollback(report, options.text, code)
    }
    if (options.preview) return finishPreview(previewUpdate(root, runner), options.text)
    if (options.agents !== undefined) validateAgentConfig(root)
    const agents = resolveAgents(root, options.agents)
    claudePlugins(root) // невалидный settings.json останавливает команду до любых изменений
    if (!agents) {
      return finish(report('needs-input', { question: QUESTION, agents: AGENTS.map(id => ({ id, selected: true })) }))
    }
    // без .git внутри submodule `git -C` вернул бы HEAD самого проекта
    const head = () => existsSync(join(kit, '.git'))
      ? runner.run('git', ['-C', kit, 'rev-parse', 'HEAD'], root).stdout.trim()
      : ''

    if (options.fromSha === undefined) {
      const before = head()
      try { writeBefore(root, before, agents) } catch { /* журнал best-effort: fs-отказ не роняет update (C6 R1) */ }
      const pull = execute({
        id: 'submodule',
        commands: () => [['git', 'submodule', 'update', '--init', '--remote', SUBMODULE]],
      }, runner, root)
      if (pull.status === 'failed') return finish(report('failed', { steps: [pull] }))
      // Контракт между версиями: старая копия из кэша плагина вызывает новую из submodule,
      // поэтому флаги `--from-sha`, `--agents`, `--text` нельзя переименовывать и удалять.
      const r = runner.run(process.execPath, [
        join(kit, 'plugins/kit/tools/kit/cli/main.mts'), 'update', '--from-sha', before,
        ...(options.agents === undefined ? [] : ['--agents', options.agents]),
        ...(options.text ? ['--text'] : []),
      ], root)
      return { code: r.code === 0 ? 0 : r.code === 2 ? 2 : 1, stdout: r.stdout, stderr: r.stderr }
    }

    if (options.agents !== undefined) saveAgents(root, agents)
    return finish(apply(root, agents, options.fromSha, head(), runner))
  } catch (error) {
    if (!(error instanceof UpdateBlocked)) throw error
    return finish(report('blocked', { reason: error.message }))
  }
}
