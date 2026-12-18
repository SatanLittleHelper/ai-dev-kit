import { run } from '../cli/run.mts'
import type { Io } from '../cli/run.mts'
import { fakeProvider } from './fake.mts'
import type { FakeData } from './fake.mts'
import { pull } from './helpers.mts'

export interface Calls {
  git: string[][]
  removed: string[]
  http: Array<{ method: string; url: string; body?: string }>
  written: Record<string, string>
}

export type GitFn = (args: string[]) => { code: number; stdout: string }
export type SessionFn = (method: string, url: string, body?: string) => { status: number; text: string }

export interface HarnessOptions {
  data?: Partial<FakeData>
  files?: Record<string, string>
  git?: GitFn
  session?: SessionFn
  sleeps?: number[]
}

export function harness(options: HarnessOptions = {}) {
  const fake = fakeProvider({ me: 'me', admin: true, pulls: [pull({ number: 42, author: 'bob', headRef: 'feature', baseRef: 'main', headSha: 'h2' })], ...options.data })
  const out: string[] = []
  const err: string[] = []
  const calls: Calls = { git: [], removed: [], http: [], written: {} }
  const files: Record<string, string> = { ...(options.files ?? {}) }
  const io: Io = {
    env: name => (name === 'FORGEJO_TOKEN' ? 'SECRET' : undefined),
    remoteUrl: () => 'git@git.example.org:team/app.git',
    readFile: path => {
      if (!(path in files)) throw new Error(`ENOENT ${path}`)
      return files[path]
    },
    writeFile: (path, text) => {
      calls.written[path] = text
      files[path] = text
    },
    git: args => {
      calls.git.push(args)
      return options.git ? options.git(args) : { code: 0, stdout: '' }
    },
    removeFile: path => {
      calls.removed.push(path)
      delete files[path]
    },
    sessionHttp: async (method, url, body) => {
      calls.http.push({ method, url, body })
      if (!options.session) throw new Error('connect ECONNREFUSED')
      return options.session(method, url, body)
    },
    sleep: async ms => { options.sleeps?.push(ms) },
    out: text => { out.push(text) },
    err: text => { err.push(text) },
    createProvider: () => fake,
  }
  return { fake, out, err, calls, files, exec: (...argv: string[]) => run(argv, io), json: () => JSON.parse(out.join('\n')) as unknown }
}

// Конфиг проекта с включённым флагом и произвольными дополнениями.
export const config = (extra: Record<string, unknown> = {}): Record<string, string> => ({
  '.claude/dev-conventions.json': JSON.stringify({ features: { forgejoPrReview: true }, ...extra }),
})
export const HIDE = { review: { hide: { tests: ['**/*.spec.*'], docs: ['docs/**'] } } }

export const hunk = (path: string, body: string[]): string =>
  [`diff --git a/${path} b/${path}`, 'index 111..222 100644', `--- a/${path}`, `+++ b/${path}`, '@@ -1,3 +1,3 @@', ...body].join('\n') + '\n'
export const BODY = [' one', '-two', '+TWO', ' three']
export const A_TS = hunk('src/a.ts', BODY)
export const A_SPEC = hunk('src/a.spec.ts', BODY)
export const GUIDE = hunk('docs/guide.md', BODY)
export const PATCH = A_TS + A_SPEC + GUIDE

const BLOCKS: Record<string, string> = { 'src/a.ts': A_TS, 'src/a.spec.ts': A_SPEC, 'docs/guide.md': GUIDE }
const BRANCH_FILES = Object.keys(BLOCKS).join('\0') + '\0'

export const gitOk: GitFn = args => {
  if (args[0] === 'rev-parse') return { code: 0, stdout: 'h2\n' }
  if (args[0] === 'merge-base') return { code: 0, stdout: 'mb1\n' }
  if (args[0] === 'log') return { code: 0, stdout: BRANCH_FILES }
  if (args[0] === 'diff') {
    const sep = args.indexOf('--')
    const stdout = sep === -1 ? PATCH : args.slice(sep + 1).map(path => BLOCKS[path] ?? '').join('')
    return { code: 0, stdout }
  }
  return { code: 0, stdout: '' }
}

export interface SessionAnnotation {
  id: string
  filePath: string
  lineStart?: number
  lineEnd?: number
  side?: 'new' | 'old'
  scope?: string
  text?: string
  suggestedCode?: string
  originalCode?: string
  source?: string
}

// Поддельный сервер сессии Plannotator: /api/draft и /api/external-annotations.
export function sessionServer(annotations: SessionAnnotation[] = []) {
  const state = { annotations, generation: 1, posted: [] as Array<Record<string, unknown>>, draftReply: undefined as { status: number; text: string } | undefined }
  const handler: SessionFn = (method, url, body) => {
    const path = new URL(url).pathname
    if (method === 'GET' && path === '/api/draft') return state.draftReply ?? { status: 200, text: JSON.stringify({ codeAnnotations: state.annotations, draftGeneration: state.generation }) }
    if (method === 'POST' && path === '/api/external-annotations') {
      state.posted.push(JSON.parse(body ?? '{}') as Record<string, unknown>)
      return { status: 200, text: '{"ids":["x"]}' }
    }
    return { status: 404, text: '{}' }
  }
  return { state, handler }
}
