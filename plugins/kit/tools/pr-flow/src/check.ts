import { checkCi } from './ci.ts'
import { validateBody } from './body.ts'
import { commitProblem } from './commit.ts'
import { commitsHere, detectPrCreate, extractPr } from './commands.ts'
import { MIGRATION_PATH, classify } from './severity.ts'
import type { ChangedFile, Severity } from './severity.ts'

// Доступ к окружению даёт адаптер: у мода Claude Code нет Node API.
export type Ports = {
  git: (args: readonly string[]) => Promise<string | undefined>
  readFile: (path: string) => Promise<string | undefined>
}
export type Verdict = { problem?: string; warning?: string }

const TRUNKS = ['main', 'master']
const DEFAULT_HEAD = ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']
const RTK = /(^|[;&|(]\s*)rtk\s+(?:proxy\s+)?/g
const NO_DIFF = 'Не удалось получить дифф относительно base: серьёзность проверена не полностью.'
const TRUNK = 'коммит в trunk запрещён. Предложи имя ветки по rules/base/git-and-commits.md, получи подтверждение пользователя, создай ветку и повтори коммит.'

async function isTrunk(ports: Ports): Promise<boolean> {
  const branch = await ports.git(['branch', '--show-current'])
  if (!branch) return false
  if (TRUNKS.includes(branch)) return true
  const head = await ports.git(DEFAULT_HEAD)
  return head?.replace(/^origin\//, '') === branch
}

async function floorFor(ports: Ports, base: string | undefined): Promise<{ floor?: Severity; warning?: string }> {
  const ref = base ? `origin/${base.replace(/^origin\//, '')}` : await ports.git(DEFAULT_HEAD)
  const range = `${ref}...HEAD`
  const names = ref ? await ports.git(['diff', '--name-status', '-M', range]) : undefined
  if (names === undefined) return { warning: NO_DIFF }

  const files: ChangedFile[] = names.split('\n').filter(Boolean).map(line => {
    const [status, ...paths] = line.split('\t')
    return { status: status ?? '', path: paths.at(-1) ?? '' }
  })
  const migrations = files.filter(file => file.status !== 'D' && MIGRATION_PATH.test(file.path)).map(file => file.path)
  const migrationDiff = migrations.length ? await ports.git(['diff', range, '--', ...migrations]) : ''
  const packageDiff = files.some(file => file.path === 'package.json') ? await ports.git(['diff', range, '--', 'package.json']) : ''

  return {
    floor: classify({ files, migrationDiff: migrationDiff ?? '', packageDiff: packageDiff ?? '' }),
    warning: migrationDiff === undefined || packageDiff === undefined ? NO_DIFF : undefined,
  }
}

async function checkDescription(ports: Ports, body: string, base: string | undefined, ci: Verdict): Promise<Verdict> {
  const { floor, warning } = await floorFor(ports, base)
  return { problem: validateBody(body, floor), warning: [ci.warning, warning].filter(Boolean).join(' ') || undefined }
}

export async function checkBody(ports: Ports, body: string, base?: string): Promise<Verdict> {
  const ci = await checkCi(ports)
  return ci.problem ? ci : checkDescription(ports, body, base, ci)
}

export async function checkCommand(ports: Ports, raw: string): Promise<Verdict> {
  const command = raw.replace(RTK, '$1')
  if (commitsHere(command) && (await isTrunk(ports))) return { problem: TRUNK }

  const message = commitProblem(command)
  if (message) return { problem: message }

  const pr = detectPrCreate(command)
  if (!pr) return {}
  const ci = await checkCi(ports)
  if (ci.problem) return ci
  let { body, base, json } = pr

  if (pr.file !== undefined) {
    const text = await ports.readFile(pr.file)
    if (text === undefined) {
      return { problem: `файл «${pr.file}» с описанием ПР не найден. Запиши его отдельным вызовом, затем создавай ПР с буквальным абсолютным путём (без переменных и подстановок).` }
    }
    if (pr.kind === 'gh') body = text
    else json = text
  }
  if (json !== undefined) {
    const parsed = extractPr(json)
    body = parsed.body
    base = parsed.base ?? base
  }
  if (body === undefined) {
    return { problem: 'не удалось определить описание ПР из команды. Передай его через --body-file (gh) или JSON-файл в -d @файл (curl).' }
  }
  return checkDescription(ports, body, base, ci)
}
