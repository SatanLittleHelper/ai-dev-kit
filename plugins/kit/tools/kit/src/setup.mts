import { join } from 'node:path'
import { doctor } from './doctor/doctor.mts'
import type { DoctorCheck, DoctorReport } from './doctor/report.mts'
import { install, type InstallReport } from './install/install.mts'
import { renderInstallText } from './install/render.mts'
import type { Agent } from './types.mts'
import { SUBMODULE, UpdateBlocked, detectAgents, resolveAgents } from './update-config.mts'
import type { Runner } from './update.mts'

export type SetupOptions = { cwd: string; text: boolean }
export type SetupReport = {
  result: 'ok' | 'failed'
  agents: Agent[]
  agentsFrom: 'config' | 'files'
  install: InstallReport
  diagnostics: DoctorCheck[]
  limits: string[]
}

const CODEX_HOOKS = 'Codex: откройте проект и одобрите хуки task-flow через /hooks (один раз; после изменения скрипта — снова)'
const blocked = (reason: string, fix?: string) =>
  ({ code: 2 as const, stdout: '', stderr: `${[reason, fix && `выполни: ${fix}`].filter(Boolean).join('\n')}\n` })

// Коллега мог подтянуть проект с новым указателем и не обновить submodule: машина готовилась бы по старой версии.
function pointerWarning(root: string, runner: Runner): string | undefined {
  const pinned = runner.run('git', ['ls-files', '--stage', '--', SUBMODULE], root, { timeout: 5_000 }).stdout.match(/^160000 (\w+)/)?.[1]
  const head = runner.run('git', ['-C', join(root, SUBMODULE), 'rev-parse', 'HEAD'], root, { timeout: 5_000 }).stdout.trim()
  if (pinned && head && pinned !== head) {
    return `submodule стоит на ${head.slice(0, 7)}, а проект закрепляет ${pinned.slice(0, 7)}: выполните git submodule update --init ${SUBMODULE} и повторите setup`
  }
}

function renderSetupText(report: SetupReport): string {
  const lines = [
    `результат: ${report.result}`,
    `агенты: ${report.agents.join(', ')} (${report.agentsFrom === 'config' ? 'из kit.agents' : 'определены по файлам проекта'})`,
    ...renderInstallText(report.install).trimEnd().split('\n').slice(1), // «результат» уже в шапке
  ]
  const actions = [
    ...report.diagnostics.map(c => `[${c.status}] ${c.id}: ${c.message}${c.fix ? ` → ${c.fix}` : ''}`),
    ...report.limits.map(line => `- ${line}`),
  ]
  if (actions.length) lines.push('требует внимания:', ...actions.map(line => `  ${line}`))
  return `${lines.join('\n')}\n`
}

// Подготовка машины уже подключённого проекта: `install` по состоянию проекта и диагностика doctor.
export function setup(options: SetupOptions, runner: Runner): { code: 0 | 1 | 2; stdout: string; stderr: string } {
  try {
    // doctor до установки: он же проверяет предусловия (git, submodule, реестр) и ничего не пишет
    const before = JSON.parse(doctor({ cwd: options.cwd, text: false }, runner).stdout) as DoctorReport
    if (before.result === 'blocked') return blocked(before.reason ?? 'диагностика невозможна', before.fix)
    const root = runner.run('git', ['rev-parse', '--show-toplevel'], options.cwd).stdout.trim()
    const chosen = resolveAgents(root)
    const agents = chosen ?? detectAgents(root)
    const installed = install({ cwd: root, text: false, agents: agents.join(',') }, runner, {
      tty: false,
      prompt: all => all,
    })
    const envelope = JSON.parse(installed.stdout) as InstallReport
    if (installed.code === 2) return blocked(envelope.reason ?? 'install заблокирован')
    const after = JSON.parse(doctor({ cwd: root, text: false, agents: agents.join(',') }, runner).stdout) as DoctorReport
    // подтверждение плагинов уже есть в отчёте install — не дублируем
    const diagnostics = after.checks.filter(c => c.status !== 'ok' && !c.id.includes(':confirmed:installed:'))
    const limits: string[] = []
    const pointer = pointerWarning(root, runner)
    if (pointer) limits.push(pointer)
    if (agents.includes('codex')) limits.push(CODEX_HOOKS)
    const failed = installed.code === 1 || after.result !== 'ok'
    const report: SetupReport = {
      result: failed ? 'failed' : 'ok', agents, agentsFrom: chosen ? 'config' : 'files',
      install: envelope, diagnostics, limits,
    }
    return {
      code: failed ? 1 : 0,
      stdout: options.text ? renderSetupText(report) : `${JSON.stringify(report, null, 2)}\n`,
      stderr: '',
    }
  } catch (error) {
    return blocked(error instanceof UpdateBlocked ? error.message : `setup прервался: ${(error as Error).message}`)
  }
}
