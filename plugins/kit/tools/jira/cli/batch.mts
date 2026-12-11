import { existsSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import type { Page } from 'playwright-core'
import { locateStep } from '../../roadmap/src/locate.mts'
import { parseRoadmap } from '../../roadmap/src/parse.mts'
import { setStepTicket } from '../../roadmap/src/ticket.mts'
import { buildReport, processBatch, readBatchStatus, reconcileBatch } from '../src/batch/runner.mts'
import { batchPath, fingerprintBatch, loadManifest, readBatch } from '../src/batch/store.mts'
import type { BatchDependencies, BatchManifest } from '../src/batch/types.mts'
import { issueUrl, loadConfig } from '../src/config.mts'
import type { JiraConfig } from '../src/config.mts'
import { CliError, EXIT, firstLine } from '../src/errors.mts'
import { assertNoLintErrors, lintMarkup, lintTitle } from '../src/draft/lint.mts'
import { createSubtaskIssue, inspectSubtask, takeParentInWork } from '../src/scenarios/create-subtask.mts'
import type { SubtaskPreflight } from '../src/scenarios/create-subtask.mts'
import { getIssue } from '../src/scenarios/get-issue.mts'
import type { BatchArgs } from './args.mts'
import type { Io } from './run.mts'

// Сохранённый корень мог исчезнуть (проект перенесли): тогда это другой корень, а не ошибка файловой системы.
function sameRoot(saved: string, current: string): boolean {
  const real = (p: string): string => { try { return realpathSync(p) } catch { return resolve(p) } }
  return real(saved) === real(current)
}

function checkTicket(root: string, roadmap: string, step: string, key?: string): void {
  const found = locateStep(root, step, roadmap)
  if ('result' in found) throw new Error('reason' in found ? found.reason : `Неоднозначный шаг ${step}`)
  const allSteps = parseRoadmap(found.markdown).steps
  const matches = allSteps.filter(s => s.id === step)
  if (matches.length !== 1 || matches[0].ticket !== 'TBD' || found.step.ticket !== 'TBD') throw new Error(`У шага ${step} уже есть ключ или файлы роадмапа расходятся.`)
  if (key && (allSteps.some(s => s.id !== step && s.ticket === key) || found.state.steps.some(s => s.id !== step && s.ticket === key))) {
    throw new Error(`Ключ ${key} уже назначен другому шагу роадмапа.`)
  }
}

export async function runBatch(args: BatchArgs, io: Io, session: <T>(config: JiraConfig, action: (p: Page) => Promise<T>) => Promise<T>): Promise<number> {
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd, encoding: 'utf8' })
  const root = git.status === 0 ? git.stdout.trim() : io.cwd
  try {
    if (args.action === 'status') {
      const state = await readBatchStatus(batchPath(root, args.id))
      io.out(JSON.stringify({ id: state.id, report: buildReport(state), items: state.items.map(({ step, key, url, status, parent, parentCheck, roadmapWritten, reason }) =>
        ({ step, key, url, status, parent, parentCheck, roadmapWritten, reason })) }))
      return 0
    }

    const config = loadConfig(root, io.readFile)
    const maySubmit = args.action === 'create' || args.action === 'resume'
    const dryRun = 'dryRun' in args ? args.dryRun : undefined
    if (maySubmit && (dryRun ?? config.dryRun ?? false)) {
      throw new CliError('Пробный запуск включён. Для отправки пакетных карточек укажите --no-dry-run.', EXIT.FAILURE, 'batch')
    }
    const timeoutMs = Number(io.env.JIRA_TIMEOUT_MS) || 30000
    let manifest: BatchManifest
    if ('manifest' in args && args.manifest) {
      manifest = loadManifest(io.readFile(resolve(io.cwd, args.manifest)), { jira: config.baseUrl, projectRoot: root, readFile: p => io.readFile(resolve(root,p)) })
      for (const draft of manifest.items) assertNoLintErrors([...lintTitle(draft.title), ...lintMarkup(draft.body)], draft.step)
      const path = batchPath(root, manifest.id)
      if (existsSync(path)) manifest.attemptNumber = readBatch(path).manifest.attemptNumber + 1
    } else {
      if (!('id' in args)) throw new Error('Не указан пакет.')
      manifest = readBatch(batchPath(root, args.id)).manifest
    }
    const path = batchPath(root, manifest.id)
    if (args.action !== 'inspect' && ((existsSync(path) && !sameRoot(readBatch(path).projectRoot, root)) || !sameRoot(manifest.projectRoot, root))) {
      throw new Error('Корень проекта изменился относительно сохранённого пакета; сверка и запись в роадмап остановлены.')
    }
    if ('id' in args && args.id !== manifest.id) throw new Error('id в manifest не совпадает с выбранным пакетом.')
    if (manifest.jira !== config.baseUrl || (existsSync(path) && readBatch(path).jira !== config.baseUrl)) throw new Error('Изменился экземпляр Jira относительно сохранённой попытки.')
    const request = (m: BatchManifest) => ({ baseUrl: config.baseUrl, timeoutMs, project: m.project, type: m.type, parent: m.parent })
    const inspect = async (p: Page, m: BatchManifest) => ({
      ...await inspectSubtask(p, request(m)), fingerprint: fingerprintBatch(m),
    })
    if (args.action === 'inspect') {
      for (const draft of manifest.items) checkTicket(root, manifest.roadmap, draft.step)
      const preflight = await session(config, p => inspect(p,manifest))
      io.out(JSON.stringify({ ...preflight, id: manifest.id, roadmap: manifest.roadmap, jira: manifest.jira, items: manifest.items }))
      return 0
    }

    let page: Page
    let route: SubtaskPreflight
    let confirmed: BatchManifest
    const warnings: string[] = []
    const deps: BatchDependencies = {
      withSession: action => session(config, p => { page = p; return action() }),
      inspect: async m => {
        confirmed = m
        route = await inspect(page,m)
        const warning = await takeParentInWork(page, config, m.parent, timeoutMs)
        if (warning) warnings.push(warning)
        return route
      },
      create: async (_item, snapshot, onCreated) => {
        try {
          const created = await createSubtaskIssue(page, { request: request(confirmed), preflight: route, item: snapshot,
            context: { baseUrl: config.baseUrl, timeoutMs, progress: io.err, onCreated: (key,url) => onCreated({key,url}) } })
          return { kind: 'created', ...created }
        } catch (error) {
          const knownAbsent = error instanceof CliError && (error.stage === 'fill' || error.code === EXIT.NOT_FOUND)
          return { kind: knownAbsent ? 'confirmed-absent' : 'unknown', reason: error instanceof CliError ? error.message : firstLine(error) }
        }
      },
      verifyParent: async (key, parent) => {
        const card = await getIssue(page, { config, key, timeoutMs })
        if (!card.parentKey) return 'unknown'
        return card.parentKey === parent ? 'match' : 'mismatch'
      },
      checkTicket,
      writeTicket: async (root, roadmap, step, key) => {
        const out = setStepTicket(root, step, { roadmap, key })
        if (out.result !== 'ok') throw new Error('reason' in out ? out.reason : 'Не удалось записать ключ.')
      },
    }
    const result = args.action === 'reconcile'
      ? await reconcileBatch(path, args.step, args.key ? { kind: 'key', key: args.key, url: issueUrl(config.baseUrl,args.key) } : { kind: 'absent' }, deps)
      : await processBatch(path, { manifest, confirm: args.confirm ?? fingerprintBatch(manifest),
        mode: args.action === 'create' ? 'create' : args.manifest ? 'replace' : 'resume' }, deps)
    io.out(JSON.stringify(warnings.length ? { ...result, warnings } : result))
    return result.result === 'completed' ? 0 : EXIT.FAILURE
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError(error instanceof Error ? error.message : 'Ошибка обработки пакета.', EXIT.FAILURE, 'batch')
  }
}
