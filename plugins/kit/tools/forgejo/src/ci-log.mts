import type { CiStatus, ForgeProvider, Repo } from './types.mts'

export const EXCERPT_LIMIT = 6000
const BEFORE = 3
const AFTER = 12
const GAP = '\n…\n'
const COMPLETE_STEP = 'Complete job'
const ERROR_LINE = /\bFAIL(ED)?\b|(?<![\w.-])(error|Error|ERROR)(?![\w.-])|[A-Z]\w*Error:|✖|✗|❌|exitcode '[1-9]/

export interface StepLog { name: string; log: string; excerpt: string; truncated: boolean }
export type CheckLog = { name: string; url: string } & ({ steps: StepLog[] } | { unavailable: string })
type Save = (name: string, text: string) => string

export function cleanLog(raw: string): string {
  return raw.replace(/^\uFEFF/, '').split('\n')
    .map(line => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, '').replace(/\u001b\[[0-9;]*m/g, '').replace(/\r$/, ''))
    .join('\n').trimEnd()
}

const unescapeAnnotation = (line: string): string =>
  line.replace(/%0D/g, '').replace(/%0A/g, '\n').replace(/%2C/g, ',').replace(/%3A/g, ':').replace(/%25/g, '%').trimEnd()

// Куски вокруг строк с ошибкой; пересекающиеся склеиваются. Строки прошедших тестов (✓) не считаются.
function errorBlocks(lines: string[]): string[] {
  const ranges: Array<[number, number]> = []
  lines.forEach((line, index) => {
    if (line.trimStart().startsWith('✓') || !ERROR_LINE.test(line)) return
    const from = Math.max(0, index - BEFORE)
    const to = Math.min(lines.length, index + AFTER + 1)
    const last = ranges.at(-1)
    if (last && from <= last[1]) last[1] = to
    else ranges.push([from, to])
  })
  return ranges.map(([from, to]) => lines.slice(from, to).join('\n'))
}

export function excerptOf(log: string): { excerpt: string; truncated: boolean } {
  if (log.length <= EXCERPT_LIMIT) return { excerpt: log, truncated: false }
  const lines = log.split('\n')
  const annotations = lines.filter(line => line.startsWith('::error')).map(unescapeAnnotation)
  const found = [...annotations, ...errorBlocks(lines.filter(line => !line.startsWith('::error')))].join(GAP)
  return { excerpt: found ? found.slice(0, EXCERPT_LIMIT) : log.slice(-EXCERPT_LIMIT), truncated: true }
}

// target_url статуса Forgejo Actions: /{owner}/{repo}/actions/runs/{номер}/jobs/{индекс}.
function targetOf(url: string, repo: Repo): { run: number; job: number } | null {
  if (!url) return null
  const parsed = new URL(url, `https://${repo.host}`)
  const found = /\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)\/jobs\/(\d+)/.exec(parsed.pathname)
  if (!found || parsed.host !== repo.host || `${found[1]}/${found[2]}`.toLowerCase() !== `${repo.owner}/${repo.repo}`.toLowerCase()) return null
  return { run: Number(found[3]), job: Number(found[4]) }
}

async function stepsOf(provider: ForgeProvider, url: string, repo: Repo, save: Save): Promise<{ steps: StepLog[] } | { unavailable: string }> {
  const target = targetOf(url, repo)
  if (!target) return { unavailable: 'проверка не из Forgejo Actions' }
  try {
    const job = (await provider.listRunJobs(target.run))[target.job]
    if (!job) return { unavailable: `джоба ${target.job} запуска ${target.run} не найдена` }
    const failed = (await provider.listJobSteps(job.id)).filter(step => step.status === 'failure')
    const real = failed.filter(step => step.name !== COMPLETE_STEP)
    const steps: StepLog[] = []
    for (const step of real.length ? real : failed) {
      const log = cleanLog(await provider.getStepLog(job.id, step.number))
      steps.push({ name: step.name, log: save(`${job.id}-${step.number}.log`, log), ...excerptOf(log) })
    }
    return steps.length ? { steps } : { unavailable: 'в джобе нет упавших шагов' }
  } catch (error) {
    const { status, message } = error as Error & { status?: number }
    if (status !== 404 && status !== 403) throw error
    return { unavailable: `лог недоступен: ${message}` }
  }
}

export async function collectCiLog(provider: ForgeProvider, number: number, repo: Repo, save: Save): Promise<{ state: CiStatus['state']; checks: CheckLog[] }> {
  const { state, checks } = await provider.getCiChecks((await provider.getPull(number)).headSha)
  const result: CheckLog[] = []
  for (const check of checks) result.push({ ...check, ...await stepsOf(provider, check.url, repo, save) })
  return { state, checks: result }
}
