// Фикстуры пакетного создания для unit-тестов (без Playwright и CLI): манифест, состояние, deps.
// Браузерная фикстура batchSandbox добавляется в Task 3; unit-фикстура не тянет playwright-core.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { batchPath, fingerprintBatch, readBatch, writeBatch } from '../src/batch/store.mts'
import type {
  BatchDependencies, BatchManifest, BatchState, CreateResult, PreflightResult,
} from '../src/batch/types.mts'

export { readBatch }

const slug = (step: string): string => step.toLowerCase()

interface FixtureOptions {
  type?: string
  parent?: string
  project?: string
  roadmap?: string
  id?: string
  jira?: string
}

type Override = Partial<Pick<import('../src/batch/types.mts').BatchItem, 'status' | 'key' | 'url' | 'parentCheck' | 'roadmapWritten' | 'reason' | 'parent'>>

export interface BatchFixtureHandle {
  path: string
  projectRoot: string
  manifest: BatchManifest
  fingerprint: string
  oldFingerprint: string
  calls: { create: number; inspect: number; verify: number; write: number }
  request(manifest?: BatchManifest): { manifest: BatchManifest; confirm: string }
  deps(over?: Partial<BatchDependencies> & { projectRoot?: string }): BatchDependencies
  updatedManifest(step?: string): BatchManifest
  createRoadmap(): string
  realRoadmapWriter(root: string): BatchDependencies['writeTicket']
  roadmapTicket(step: string, root?: string): string | undefined
}

export function batchFixture(steps: string[], overrides: Record<string, Override> = {}, options: FixtureOptions = {}): BatchFixtureHandle {
  const projectRoot = mkdtempSync(join(tmpdir(), 'jira-batch-unit-'))
  const id = options.id ?? 'roadmap-release'
  const manifestBase = {
    id,
    roadmap: options.roadmap ?? 'rm',
    jira: options.jira ?? 'https://jira.example',
    projectRoot,
    project: options.project ?? 'ACD',
    type: options.type ?? 'Подзадача',
    parent: options.parent ?? 'ACD-42',
    attemptNumber: 1,
    items: steps.map(step => ({
      step,
      titleFile: `tmp/drafts/${slug(step)}.title.txt`,
      bodyFile: `tmp/drafts/${slug(step)}.body.txt`,
      title: `Заголовок ${step}`,
      body: `Описание ${step}`,
    })),
  } satisfies BatchManifest
  const fingerprint = fingerprintBatch(manifestBase)

  const state: BatchState = {
    id,
    manifest: manifestBase,
    jira: manifestBase.jira,
    roadmap: manifestBase.roadmap,
    fingerprint,
    projectRoot,
    project: manifestBase.project,
    type: manifestBase.type,
    parent: manifestBase.parent,
    updatedAt: new Date().toISOString(),
    items: steps.map(step => ({
      step,
      titleFile: `tmp/drafts/${slug(step)}.title.txt`,
      bodyFile: `tmp/drafts/${slug(step)}.body.txt`,
      parent: overrides[step]?.parent ?? manifestBase.parent,
      status: overrides[step]?.status ?? 'queued',
      ...(overrides[step]?.key !== undefined ? { key: overrides[step].key } : {}),
      ...(overrides[step]?.url !== undefined ? { url: overrides[step].url } : {}),
      ...(overrides[step]?.reason !== undefined ? { reason: overrides[step].reason } : {}),
      parentCheck: overrides[step]?.parentCheck ?? 'pending',
      roadmapWritten: overrides[step]?.roadmapWritten ?? false,
      attempts: [],
    })),
  }
  const path = batchPath(projectRoot, id)
  writeBatch(path, state)

  const calls = { create: 0, inspect: 0, verify: 0, write: 0 }
  let createdRoot: string | undefined

  const deps = (over: Partial<BatchDependencies> & { projectRoot?: string } = {}): BatchDependencies => ({
    inspect: over.inspect ?? (async (): Promise<PreflightResult> => { calls.inspect++; return { fingerprint, project: manifestBase.project, requestedType: manifestBase.type, availableTypes: [manifestBase.type], parent: manifestBase.parent, route: 'create-dialog' } }),
    create: over.create ?? (async (_item, _snapshot, onCreated): Promise<CreateResult> => { calls.create++; const key = 'ACD-999'; await onCreated({ key, url: `u/${key}` }); return { kind: 'created', key, url: `u/${key}` } }),
    verifyParent: over.verifyParent ?? (async () => { calls.verify++; return 'match' as const }),
    writeTicket: over.writeTicket ?? (async () => { calls.write++ }),
  })

  return {
    path,
    projectRoot,
    manifest: manifestBase,
    fingerprint,
    oldFingerprint: fingerprint,
    calls,
    request: (manifest = manifestBase) => ({ manifest, confirm: fingerprintBatch(manifest) }),
    deps,
    updatedManifest: (step = steps[0]) => ({
      ...manifestBase,
      items: manifestBase.items.map(item => item.step === step ? { ...item, body: `${item.body} (изменено)` } : item),
    }),
    createRoadmap: () => {
      createdRoot = projectRoot
      const dir = 'docs/rm'
      const md = `${dir}/2026-01-01-rm-roadmap.md`
      const stepsMd = steps.map(step => `- [ ] ${step} — ${step} (Jira: TBD)`).join('\n')
      writeFile(join(projectRoot, md), `# Роадмап: rm\n\n## Задачи\n\n${stepsMd}\n`)
      const stateJson = {
        feature: 'rm',
        roadmapPath: md,
        updatedAt: '2026-01-01T00:00:00.000Z',
        steps: steps.map(step => ({
          id: step, title: step, ticket: 'TBD', dependsOn: [], estimate: null, stepFolder: null,
          status: 'not-started', specPath: null, testPlanPath: null, planPath: null,
        })),
      }
      writeFile(join(projectRoot, `${dir}/roadmap-state.json`), `${JSON.stringify(stateJson, null, 2)}\n`)
      return projectRoot
    },
    realRoadmapWriter: () => async (root, roadmap, step, key) => {
      const { setStepTicket } = await import('../../roadmap/src/ticket.mts')
      const response = setStepTicket(root, step, { roadmap, key })
      if (response.result !== 'ok') throw new Error(response.reason ?? `roadmap ticket ${step} заблокирован`)
    },
    roadmapTicket: (step, root = createdRoot ?? projectRoot) => {
      const raw = JSON.parse(readFileSync(join(root, 'docs/rm/roadmap-state.json'), 'utf8')) as { steps: { id: string; ticket: string }[] }
      return raw.steps.find(candidate => candidate.id === step)?.ticket
    },
  }
}

function writeFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}
