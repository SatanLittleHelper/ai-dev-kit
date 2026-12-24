import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, join, resolve, sep } from 'node:path'
import {
  MARKETPLACE, STACK_PLUGINS, SUBMODULE, UpdateBlocked, channelPluginIds, channelStates, claudePlugins, codexPlugins, kitMissingDiagnosis,
  marketplaceNames, readText, resolveAgents, saveAgents, selectPlugins, usesPrettier, validateAgentConfig,
} from './update-config.mts'
import { jiraQuestion, renderJiraQuestion, type JiraQuestion } from './jira-choice.mts'
import { AGENTS, type Agent } from './types.mts'
import { KIT_CLI } from './install/confirm.mts'
import { componentRows, remainingActions, type ComponentRow, type Ran } from './update-components.mts'
import { previewUpdate, renderPreviewText, workflowOf, type PreviewReport } from './update-preview.mts'
import { migratePrFlow } from './migrate-pr-flow.mts'
import { connectLintConfigs, lintNotes, renderLint } from './lint-configs/connect.mts'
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
  components?: ComponentRow[]
  workflow?: NonNullable<PreviewReport['workflow']>
  remaining?: string[]
  restartAgents?: Agent[]
  jira?: JiraQuestion
}
type Plan = {
  id: string
  skip?: string
  note?: string
  // выполняется перед командами; сбой даёт только предупреждение
  prepare?: string[]
  // при совпадении с выводом упрекнувшей обязательной команды та выполняется повторно один раз
  retry?: RegExp
  commands: () => string[][]
}

const CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const
export const QUESTION = 'Для каких агентов ставить кит? По умолчанию для всех: отметьте, кого исключить.'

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

const finishPreview = (r: PreviewReport, text: boolean): { code: 0 | 2; stdout: string; stderr: string } => ({
  code: r.result === 'blocked' ? 2 : 0,
  stdout: text ? renderPreviewText(r) : `${JSON.stringify(r, null, 2)}\n`,
  stderr: '',
})

function renderRollbackText(r: RollbackReport): string {
  const lines = [`результат: ${r.result}${r.preview ? ' (план, без применения)' : ''}`]
  if (r.reason) lines.push(r.reason)
  if (r.beforeSha) lines.push(`подоткатно: ${r.beforeSha} (после прогона ${r.afterSha ?? '?'})`)
  if (r.plan.unsupported.length) lines.push('не поддерживается (до отката):', ...r.plan.unsupported.map(x => `  - ${x}`))
  for (const b of r.boundaries) lines.push(`  ${b.kind}${b.path ? ` ${b.path}` : ''}: ${b.status}${b.reason ? ` (${b.reason})` : ''}`)
  if (r.remaining.length) lines.push('осталось сделать:', ...r.remaining.map(x => `  - ${x}`))
  return `${lines.join('\n')}\n`
}

const finishRollback = (r: RollbackReport, text: boolean, code: 0 | 1 | 2): { code: 0 | 1 | 2; stdout: string; stderr: string } =>
  ({ code, stdout: text ? renderRollbackText(r) : `${JSON.stringify(r, null, 2)}\n`, stderr: '' })

const rollbackBlocked = (reason: string, text: boolean) => finishRollback({
  result: 'blocked', reason: `${reason}; откат не начинался; вручную: git -C ${SUBMODULE} checkout <sha> и ${KIT_CLI} install`,
  plan: { unsupported: [], affected: [] }, boundaries: [], remaining: [],
}, text, 2)

function report(result: UpdateReport['result'], extra: Partial<UpdateReport> = {}): UpdateReport {
  return { result, steps: [], addedPlugins: [], changedFiles: [], restartRequired: false, ...extra }
}

function execute(plan: Plan, runner: Runner, root: string, ran: Ran[] = []): Step {
  const { id } = plan
  if (plan.skip) return { id, status: 'skipped', reason: plan.skip }
  const output: string[] = []
  const warnings: string[] = []
  const done = (status: 'ok' | 'failed', reason?: string): Step =>
    ({ id, status, reason, output: output.filter(Boolean).join('\n'), warnings })
  const failures: string[] = []
  const run = ([command, ...args]: string[], required: boolean) => {
    const argv = [command, ...args]
    let r = runner.run(command, args, root)
    // гонка на общем маркетплейсе (см. codex-plugins): идемпотентную команду повторяем один раз
    if (required && r.code !== 0 && plan.retry?.test(`${r.stderr}\n${r.stdout}`)) {
      warnings.push(`${argv.join(' ')}: код ${r.code} — ретрай по ошибке гонки`)
      r = runner.run(command, args, root)
    }
    ran.push({ argv, code: r.code })
    output.push(r.stdout.trim())
    if (r.code !== 0 && required) {
      output.push(r.stderr.trim())
      failures.push(`${argv.join(' ')}: код ${r.code}`)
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

function stepPlans(root: string, agents: Agent[], runner: Runner): Plan[] {
  const on = (agent: Agent) => agents.includes(agent)
  const unless = (agent: Agent) => on(agent) ? undefined : `агент ${agent} не выбран`
  const sh = (script: string, ...args: string[]) => ['bash', join(root, SUBMODULE, script), ...args]
  const claude = on('claude') && runner.has('claude')
  const codex = on('codex') && runner.has('codex')
  const flags = on('codex') ? ['--codex'] : []

  return [
    { id: 'agents-md', skip: unless('codex'), commands: () => [sh('rules/build-agents-md.sh')] },
    {
      id: 'claude-plugins',
      skip: unless('claude'),
      note: claude ? undefined : 'CLI claude не найден: обновление marketplace и плагинов пропущено',
      // до установки: по устаревшей копии marketplace новый плагин не найдётся
      prepare: claude ? ['claude', 'plugin', 'marketplace', 'update', MARKETPLACE] : undefined,
      commands: () => {
        const names = selectPlugins(root, marketplaceNames(root), claudePlugins(root))
        if (!names.length) return []
        const refresh = claude ? names.map(name => ['claude', 'plugin', 'update', `${name}@${MARKETPLACE}`]) : []
        return [sh('mods/install-mods.sh', ...names), ...refresh]
      },
    },
    {
      id: 'codex-plugins',
      skip: unless('codex'),
      note: codex ? undefined : 'CLI codex не найден: обновление marketplace пропущено',
      // канал Claude обновляет тот же маркетплейс раньше: Codex видит изменение «в полёте» и падает, повтор идемпотентен
      retry: /changed while .* was in flight/i,
      commands: () => {
        const names = selectPlugins(root, ['kit', ...Object.keys(STACK_PLUGINS)], codexPlugins(root))
        if (!names.length) return []
        const refresh = codex ? [['codex', 'plugin', 'marketplace', 'upgrade', MARKETPLACE]] : []
        return [sh('mods/install-codex-plugins.sh', ...names), ...refresh]
      },
    },
    { id: 'opencode', skip: unless('opencode'), commands: () => [sh('mods/install-opencode.sh')] },
    {
      id: 'hooks',
      commands: () => [
        ...(on('claude') ? [sh('rules/hooks/remove-commit-rules.sh')] : []),
        ...(on('claude') || on('codex')
          ? [sh('rules/hooks/install-kit-sync.sh', ...flags), sh('rules/hooks/install-flow-guard.sh', ...flags)]
          : []),
        sh('rules/hooks/install-pre-push.sh'),
      ],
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

// Подключение конфигов линтера идёт в процессе, без shell: код шага детерминирован и покрыт тестами.
function lintConfigsStep(root: string): Step {
  const id = 'lint-configs'
  try {
    const report = connectLintConfigs(root)
    if (report.status === 'skipped') return { id, status: 'skipped', reason: report.reason }
    return { id, status: 'ok', output: renderLint(report), warnings: lintNotes(report) }
  } catch (error) {
    return { id, status: 'failed', reason: (error as Error).message }
  }
}

// old-объект может быть недоступен (shallow-клон): тогда остаётся пометка, остальной отчёт живой
function appliedWorkflow(root: string, before: string, after: string, runner: Runner): NonNullable<UpdateReport['workflow']> {
  const git = (...args: string[]) => runner.run('git', ['-C', join(root, SUBMODULE), ...args], root)
  if (!before || git('cat-file', '-e', `${before}^{commit}`).code !== 0) return { significant: [], note: 'история недоступна' }
  return workflowOf(before, after, git)
}

function apply(root: string, agents: Agent[], before: string, after: string, runner: Runner): UpdateReport {
  const statesBefore = channelStates(root, agents)
  const known = Object.values(statesBefore).flatMap(Object.keys)
  const agentsMd = readText(root, 'AGENTS.md')
  const steps: Step[] = [{ id: 'submodule', status: 'ok' }]
  const ran: Ran[] = []
  for (const plan of stepPlans(root, agents, runner)) steps.push(execute(plan, runner, root, ran))
  steps.push(lintConfigsStep(root))
  steps.push(migratePrFlow(root, agents, runner, statesBefore))
  steps.push(execute(formatPlan(root, agentsMd), runner, root))
  try { appendAfter(root, before, after) } catch { /* журнал best-effort: его сбой не роняет обновление */ }
  const status = runner.run('git', ['status', '--short'], root).stdout
  const components = componentRows(root, agents, runner, steps, ran)
  const restartAgents = agents.filter(agent => agent !== 'opencode' && components.some(row => row.channel === agent && row.status === 'updated'))
  const jira = jiraQuestion(root)
  return report(steps.some(step => step.status === 'failed') ? 'failed' : 'ok', {
    ...(jira ? { jira } : {}),
    submodule: { before, after },
    steps,
    addedPlugins: channelPluginIds(root, agents).filter(id => !known.includes(id)),
    changedFiles: status.split('\n').filter(Boolean),
    restartRequired: restartAgents.length > 0,
    components,
    restartAgents,
    workflow: appliedWorkflow(root, before, after, runner),
    remaining: remainingActions(agents, runner, steps, components),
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
  const groups = [['updated', 'обновлено'], ['skipped', 'пропущено'], ['failed', 'не удалось']] as const
  for (const [status, label] of groups) {
    const names = (r.components ?? []).filter(row => row.status === status).map(row => `${row.id} (${row.channel})`)
    if (names.length) lines.push(`${label}: ${names.join(', ')}`)
  }
  if (r.workflow?.significant.length) {
    lines.push('изменения правил и workflow:', ...r.workflow.significant.slice(0, 5).map(subject => `  - ${subject}`))
    if (r.workflow.significant.length > 5) lines.push(`  …и ещё ${r.workflow.significant.length - 5}`)
  }
  if (r.workflow?.note) lines.push(`workflow: ${r.workflow.note}`)
  if (r.remaining?.length) lines.push('осталось сделать:', ...r.remaining.map(line => `  - ${line}`))
  if (r.addedPlugins.length) lines.push(`добавлены плагины: ${r.addedPlugins.join(', ')}`)
  if (r.changedFiles.length) lines.push('изменённые файлы:', ...r.changedFiles)
  if (r.restartAgents?.length) lines.push(`перезапустите: ${r.restartAgents.join(', ')}`)
  if (r.jira) lines.push(...renderJiraQuestion(r.jira))
  return `${lines.join('\n')}\n`
}

export function update(options: UpdateOptions, runner: Runner): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  const finish = (r: UpdateReport) => ({
    code: CODES[r.result],
    stdout: options.text ? renderUpdateText(r) : `${JSON.stringify(r, null, 2)}\n`,
    stderr: '',
  })
  try {
    // --preview не входит в контракт re-exec и не доходит до git
    if (options.preview && options.fromSha !== undefined) {
      return finishPreview({ result: 'blocked', reason: '--preview несовместим с --from-sha (контракт re-exec); применение не начиналось' }, options.text)
    }
    if (options.rollback && options.fromSha !== undefined) {
      return rollbackBlocked('--rollback несовместим с --from-sha (контракт re-exec)', options.text)
    }
    const top = runner.run('git', ['rev-parse', '--show-toplevel'], options.cwd)
    if (top.code !== 0) throw new UpdateBlocked('это не git-репозиторий')
    const root = top.stdout.trim()
    const kit = join(root, SUBMODULE)
    // update читает с диска только манифест маркетплейса submodule'а, поэтому требуем инициализированный gitlink,
    // а не реестр: отсутствие реестра на диске объяснит install (он его и применяет).
    // rollback не гейтим: у него собственный guard с ручным маршрутом (`git -C ... checkout`),
    // и он работает по журналу, а не по дереву submodule'а.
    if (!options.rollback && (!existsSync(kit) || !existsSync(join(kit, '.git')))) {
      const index = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root)
      const diagnosis = kitMissingDiagnosis(root, index.stdout)
      throw new UpdateBlocked(`${diagnosis.reason}: выполните ${diagnosis.fix}`)
    }
    // откат — до сетевого preview и до выбора агентов (агенты берутся из журнала)
    if (options.rollback) {
      const { report, code } = rollback(root, runner, { preview: Boolean(options.preview) })
      return finishRollback(report, options.text, code)
    }
    if (options.preview) return finishPreview(previewUpdate(root, runner), options.text)
    if (options.agents !== undefined) validateAgentConfig(root)
    const agents = resolveAgents(root, options.agents)
    if (agents?.includes('claude')) claudePlugins(root) // сохраняем ранний отказ для выбранного канала Claude Code
    if (!agents) {
      return finish(report('needs-input', { question: QUESTION, agents: AGENTS.map(id => ({ id, selected: true })) }))
    }
    // без .git внутри submodule `git -C` вернул бы HEAD самого проекта
    const head = () => existsSync(join(kit, '.git'))
      ? runner.run('git', ['-C', kit, 'rev-parse', 'HEAD'], root).stdout.trim()
      : ''

    if (options.fromSha === undefined) {
      const before = head()
      try { writeBefore(root, before, agents) } catch { /* журнал best-effort */ }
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
