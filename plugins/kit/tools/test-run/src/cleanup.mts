import { readdirSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { alive, artifactStat, blocked, isRunDocument, ok, readState, RUN_ID, STATE_FILE, unverifiedApps, unverifiedReason, type Response } from './common.mts'

export function cleanup(root: string): Response {
  const state = readState(root)
  if (!state) return blocked('Нет состояния прогона: убирать нечего.')
  const unverified = unverifiedApps(state)
  if (unverified.length) return blocked(unverifiedReason(unverified))
  const running = state.apps.filter(alive).map(entry => entry.name)
  if (running.length) return blocked(`Сначала выполните stop: работают ${running.join(', ')}.`)

  const targets = [
    ...(isRunDocument(state.planPath, '-test-plan.md') ? [state.planPath] : []),
    ...(isRunDocument(state.reportPath, '-test-report.md') ? [state.reportPath] : []),
    ...state.apps.filter(entry => entry.owned && /^tmp\/logs\/[\w.-]+\.log$/.test(entry.log)).map(entry => entry.log),
  ]
  const deleted: string[] = []

  for (const target of targets) {
    if (!artifactStat(root, target)?.isFile()) continue
    rmSync(join(root, target), { force: true })
    deleted.push(target)
  }

  const evidence = state.run && RUN_ID.test(state.run) ? `tmp/reports/${state.run}` : undefined
  if (evidence && artifactStat(root, evidence)?.isDirectory()) {
    rmSync(join(root, evidence), { recursive: true, force: true })
    deleted.push(evidence)
  }

  for (const dir of ['tmp/logs', 'tmp/reports', 'tmp/test-plans']) {
    const path = join(root, dir)
    if (artifactStat(root, dir)?.isDirectory() && readdirSync(path).length === 0) rmdirSync(path)
  }

  if (artifactStat(root, STATE_FILE)?.isFile()) {
    rmSync(join(root, STATE_FILE), { force: true })
    deleted.push(STATE_FILE)
  }

  return ok({ deleted })
}
