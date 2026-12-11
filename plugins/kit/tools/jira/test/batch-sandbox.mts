import assert from 'node:assert/strict'
import { join } from 'node:path'
import { read, write, roadmapMd, stepLine, stepState, stateJson } from '../../roadmap/test/support.mts'
import { batchPath, fingerprintBatch, loadManifest, stateFromManifest, writeBatch } from '../src/batch/store.mts'
import type { BatchItem } from '../src/batch/types.mts'
import { sandbox } from './support.mts'
import type { FakeJira } from './fake-jira.mts'

export function batchSandbox(fake: FakeJira, steps: string[], options: { parent?: string; type?: string; A1?: Partial<BatchItem> } = {}) {
  const { cwd, run } = sandbox(fake)
  fake.state.projects.push({ key: 'ACD', name: 'Проект ACD' })
  fake.state.parents = ['ACD-42', 'ACD-43']
  fake.state.commonSubtaskParents = { 'ACD-42': true, 'ACD-43': true }
  fake.state.parentCreateActions = { 'ACD-42': true, 'ACD-43': true }
  fake.state.types = ['Задача', 'Подзадача']
  fake.state.keySeq = options.A1 ? 102 : 101
  const draft = { id: 'roadmap-release', roadmap: 'rm', project: 'ACD', type: options.type ?? 'Подзадача', parent: options.parent ?? 'ACD-42',
    items: steps.map(step => ({ step, titleFile: write(cwd, step + '.title', step), bodyFile: write(cwd, step + '.body', 'Описание ' + step) })) }
  const manifest = join(cwd,'manifest.json')
  const save = () => write(cwd, 'manifest.json', JSON.stringify(draft))
  save()
  write(cwd, 'docs/rm/2026-01-01-rm-roadmap.md', roadmapMd(...steps.map(step => stepLine(step))))
  write(cwd, 'docs/rm/roadmap-state.json', stateJson(steps.map(step => stepState(step)), 'rm'))
  const statePath = batchPath(cwd, draft.id)
  if (options.A1) {
    const m = loadManifest(JSON.stringify(draft), { jira: fake.url, projectRoot: cwd, readFile: path => read(cwd, path.split('/').at(-1)!) })
    const state = stateFromManifest(m, fingerprintBatch(m))
    Object.assign(state.items[0], options.A1)
    if (options.A1.key) state.items[0].url = fake.url + '/browse/' + options.A1.key
    writeBatch(statePath, state)
  }
  return { cwd, run, manifest, statePath, inspect: async () => {
    const out = await run(['batch', 'inspect', '--manifest', manifest])
    assert.equal(out.code, 0, out.stderr)
    return JSON.parse(out.stdout) as { fingerprint: string }
  }, setType(type: string) { draft.type = type; save() }, setParent(parent: string) { draft.parent = parent; save() },
  setDryRun(value: boolean) {
    const config = JSON.parse(read(cwd,'.claude/dev-conventions.json')) as { jira: Record<string, unknown> }
    config.jira.dryRun = value
    write(cwd,'.claude/dev-conventions.json',JSON.stringify(config))
  },
  roadmapTicket: (id: string) => JSON.parse(read(cwd, 'docs/rm/roadmap-state.json')).steps.find((s: {id:string}) => s.id === id)?.ticket }
}
