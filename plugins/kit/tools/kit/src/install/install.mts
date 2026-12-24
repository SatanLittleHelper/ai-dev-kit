import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { checkSchema, loadRegistry } from '../registry.mts'
import { projectBasePlugins } from '../project.mts'
import { AGENTS, type Agent, type RegistryEntry } from '../types.mts'
import {
  STACK_PLUGINS, SUBMODULE, UpdateBlocked, claudePlugins, codexPlugins, kitMissingDiagnosis,
  selectAgentsForInstall,
  selectPlugins, validateAgentConfig,
} from '../update-config.mts'
import { QUESTION, type Runner } from '../update.mts'
import { jiraQuestion, saveJira, type JiraQuestion, type JiraReply } from '../jira-choice.mts'
import { applyArtifacts, type ApplyResult } from './apply.mts'
import { KIT_CLI, confirmInstall, type InstallComponent } from './confirm.mts'
import { connectLintConfigs, lintNotes } from '../lint-configs/connect.mts'
import { renderInstallText } from './render.mts'

export type InstallOptions = { cwd: string; text: boolean; agents?: string }
export type InstallContext = { tty: boolean; prompt: (agents: Agent[]) => Agent[]; promptJira?: (question: JiraQuestion) => JiraReply | null }
export type InstallStep = { id: string; status: 'ok' | 'failed' | 'skipped'; reason?: string; notes?: string[] }
export type InstallReport = {
  result: 'ok' | 'failed' | 'blocked' | 'needs-input'
  reason?: string
  question?: string
  agents: readonly Agent[] | readonly { id: Agent; selected: boolean }[]
  steps: InstallStep[]
  files?: ApplyResult
  restartRequired?: boolean
  components?: InstallComponent[]
  componentsNote?: string
  issues?: { step: string; reason?: string; fix: string }[]
  restartAgents?: Agent[]
  jira?: JiraQuestion
}

const CODES = { ok: 0, failed: 1, blocked: 2, 'needs-input': 2 } as const
const GIT_TIMEOUT = 5_000
// Эффекты исполняют установщики кита (npm/curl внутри), интерактив им не положен.
const EFFECT_TIMEOUT = 600_000

type Effect = {
  id: string
  // фатальный сбой прерывает прогон (код 1); best-effort помечает шаг и продолжает
  fatal: boolean
  skip?: string
  commands: () => string[][]
}

function effects(root: string, kit: string, agents: Agent[], entries: RegistryEntry[], stackPlugins: string[], runner: Runner): Effect[] {
  const on = (agent: Agent) => agents.includes(agent)
  const sh = (script: string, ...args: string[]) => ['bash', join(kit, script), ...args]
  const recurse = runner.run('git', ['config', '--get', 'submodule.recurse'], root, { timeout: GIT_TIMEOUT })
  // Порядок эффектов наследует setup.sh до C2: сначала регистрационные хуки агентов
  // (они создают settings.json), затем машинные включения плагинов, затем defaults и хук git.
  // Управляемые файлы артефактами адаптеров пишет финальный шаг apply (инвариант писателя).
  return [
    {
      id: 'submodule-recurse',
      fatal: false,
      skip: recurse.stdout.trim() === 'true' ? 'submodule.recurse уже включён' : undefined,
      commands: () => [['git', 'config', 'submodule.recurse', 'true']],
    },
    { id: 'migrate', fatal: false, commands: () => [sh('mods/migrate-legacy-skills.sh')] },
    {
      // Хуки агентов живут в управляемых файлах, но пишутся в прежнем порядке установщиками:
      // так финальный побайтный вид задаёт слияние адаптера, идентичное артефакту (паритет B2).
      id: 'hooks',
      fatal: true,
      skip: on('claude') ? undefined : 'агент claude не выбран',
      commands: () => [sh('rules/hooks/remove-commit-rules.sh'), sh('rules/hooks/install-kit-sync.sh'), sh('rules/hooks/install-flow-guard.sh')],
    },
    {
      id: 'claude-plugins',
      // без CLI claude установщик пишет конфиг и печатает подсказку, не падая; отсутствие CLI фатальным быть не может
      fatal: runner.has('claude'),
      skip: on('claude') ? undefined : 'агент claude не выбран',
      // состав из реестра (проектные базовые + детект стека по package.json),delivery-исключения применены
      commands: () => [sh('mods/install-mods.sh', ...[...projectBasePlugins(entries), ...stackPlugins])],
    },
    {
      id: 'codex-plugins',
      fatal: runner.has('codex'),
      skip: on('codex') ? undefined : 'агент codex не выбран',
      commands: () => {
        const names = selectPlugins(root, ['kit', ...Object.keys(STACK_PLUGINS)], codexPlugins(root))
        return names.length ? [sh('mods/install-codex-plugins.sh', ...names)] : []
      },
    },
    {
      // наследует setup.sh: без `claude` CLI скрипт падает, и это фатально; без выбранного claude шаг не нужен
      id: 'dependencies',
      fatal: true,
      skip: on('claude') ? undefined : 'агент claude не выбран',
      commands: () => [sh('dependencies/install.sh')],
    },
    { id: 'dev-conventions', fatal: true, commands: () => [sh('defaults/install-dev-conventions.sh')] },
    { id: 'pre-push', fatal: true, commands: () => [sh('rules/hooks/install-pre-push.sh')] },
  ]
}

function runEffect(effect: Effect, runner: Runner, root: string): InstallStep {
  if (effect.skip) return { id: effect.id, status: 'skipped', reason: effect.skip }
  try {
    const commands = effect.commands()
    if (!commands.length) return { id: effect.id, status: 'skipped', reason: 'все плагины отключены' }
    const failures: string[] = []
    for (const [command, ...args] of commands) {
      const r = runner.run(command, args, root, { timeout: EFFECT_TIMEOUT })
      if (r.code !== 0) failures.push(`${[command, ...args].join(' ')}: код ${r.code} ${r.stderr.trim()}`.trim())
    }
    return failures.length ? { id: effect.id, status: 'failed', reason: failures.join('; ') } : { id: effect.id, status: 'ok' }
  } catch (error) {
    return { id: effect.id, status: 'failed', reason: (error as Error).message }
  }
}

// Подключение конфигов линтера: в процессе, без shell; сбой не фатален для установки агентов.
function lintConfigsStep(root: string, kit: string): InstallStep {
  const id = 'lint-configs'
  try {
    const report = connectLintConfigs(root, kit)
    if (report.status === 'skipped') return { id, status: 'skipped', reason: report.reason }
    return { id, status: 'ok', notes: lintNotes(report) }
  } catch (error) {
    return { id, status: 'failed', reason: (error as Error).message }
  }
}

export function install(
  options: InstallOptions, runner: Runner, ctx: InstallContext,
): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  const finish = (report: InstallReport) => ({
    code: CODES[report.result],
    stdout: options.text ? renderInstallText(report) : `${JSON.stringify(report, null, 2)}\n`,
    stderr: '',
  })
  const emptyFiles: ApplyResult = { created: [], changed: [], unchanged: [] }
  try {
    const top = runner.run('git', ['rev-parse', '--show-toplevel'], options.cwd, { timeout: GIT_TIMEOUT })
    if (top.code !== 0) throw new UpdateBlocked('это не git-репозиторий')
    const root = top.stdout.trim()
    if (!root) throw new UpdateBlocked('git не вернул корень репозитория')
    const kit = join(root, SUBMODULE)
    if (!existsSync(join(kit, 'registry', 'components.json'))) {
      const index = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root, { timeout: GIT_TIMEOUT })
      const diagnosis = kitMissingDiagnosis(root, index.stdout)
      throw new UpdateBlocked(`${diagnosis.reason}: выполните ${diagnosis.fix}`)
    }
    const registry = loadRegistry(kit)
    if (!registry.ok) throw new UpdateBlocked(registry.message)
    const schema = checkSchema(registry.entries)
    if (schema.length) throw new UpdateBlocked(`registry/components.json: ${schema.map(finding => finding.message).join(', ')}`)
    const entries = registry.entries as RegistryEntry[]
    validateAgentConfig(root)
    const selected = selectAgentsForInstall(root, options.agents, ctx)
    if (selected === 'needs-input') {
      return finish({
        result: 'needs-input',
        question: QUESTION,
        agents: AGENTS.map(id => ({ id, selected: true })),
        steps: [],
      })
    }
    const plugins = claudePlugins(root) // невалидный settings.json останавливает установку до любых изменений — как в kit update
    const stackPlugins = selectPlugins(root, Object.keys(STACK_PLUGINS), plugins)
    const steps: InstallStep[] = []
    let aborted = false
    for (const effect of effects(root, kit, selected, entries, stackPlugins, runner)) {
      if (aborted) {
        steps.push({ id: effect.id, status: 'skipped', reason: 'установка прервана фатальным шагом' })
        continue
      }
      const step = runEffect(effect, runner, root)
      steps.push(step)
      if (step.status === 'failed' && effect.fatal) aborted = true
    }

    steps.push(aborted
      ? { id: 'lint-configs', status: 'skipped', reason: 'установка прервана фатальным шагом' }
      : lintConfigsStep(root, kit))

    let files = emptyFiles
    if (aborted) {
      steps.push({ id: 'apply', status: 'skipped', reason: 'установка прервана фатальным шагом' })
    } else {
      try {
        // apply — единственный и последний писатель управляемых файлов за прогон
        files = applyArtifacts(root, selected, entries, stackPlugins)
        steps.push({ id: 'apply', status: 'ok' })
      } catch (error) {
        steps.push({ id: 'apply', status: 'failed', reason: (error as Error).message })
      }
    }
    let components: InstallComponent[] = []
    let componentsNote: string | undefined
    if (aborted) componentsNote = 'подтверждение не выполнялось: установка прервана'
    else {
      try {
        components = confirmInstall(root, selected, entries, runner)
      } catch (error) {
        componentsNote = `подтверждение не выполнено: ${(error as Error).message}`
      }
    }
    // вопрос о Jira не блокирует установку: без терминала или при негодном ответе остаётся напоминанием
    let jira = aborted ? null : jiraQuestion(root)
    if (jira && ctx.tty && ctx.promptJira) {
      const reply = ctx.promptJira(jira)
      if (reply) {
        try {
          saveJira(root, reply)
          jira = null
        } catch (error) {
          if (!(error instanceof UpdateBlocked)) throw error
        }
      }
    }
    const ran = (id: string) => steps.some(step => step.id === id && step.status === 'ok')
    // без CLI установщик только пишет конфиг: перезапускать нечего
    const restartAgents = selected.filter(agent => ran(`${agent}-plugins`) && runner.has(agent))
    const fix = `${KIT_CLI} install --agents ${selected.join(',')}`
    const issues = steps.filter(step => step.status === 'failed').map(step => ({ step: step.id, reason: step.reason, fix }))
    return finish({
      result: issues.length || components.some(row => row.confirmed === 'failed') ? 'failed' : 'ok',
      agents: selected,
      steps,
      files,
      restartRequired: restartAgents.length > 0,
      components,
      ...(componentsNote ? { componentsNote } : {}),
      issues,
      restartAgents,
      ...(jira ? { jira } : {}),
    })
  } catch (error) {
    // Контракт: установка не началась — код 2 с читаемой причиной, а не стек-трейс.
    if (!(error instanceof UpdateBlocked)) throw error
    return finish({ result: 'blocked', reason: error.message, agents: [], steps: [] })
  }
}
