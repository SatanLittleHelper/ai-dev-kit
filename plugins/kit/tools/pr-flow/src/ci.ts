import type { Ports, Verdict } from './check.ts'

const CONFIG = '.claude/dev-conventions.json'
const ROOTS = ['.github/workflows', '.forgejo/workflows', '.gitea/workflows', '.gitlab-ci.yml', CONFIG]
// `-z`: имена не экранируются; `--full-tree`: пути от корня, даже если команда запущена из подпапки.
const LIST = ['ls-tree', '-r', '-z', '--name-only', '--full-tree', 'HEAD', '--', ...ROOTS]
const CI_FILE = /^(?:\.(?:github|forgejo|gitea)\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml)$/
const NO_CI = `CI в проекте не найден, PR не создаётся. Добавьте workflow (.github/workflows, .forgejo/workflows, .gitea/workflows или .gitlab-ci.yml) и закоммитьте его либо опишите внешний CI ключом ci.external в ${CONFIG} и закоммитьте настройки. Без согласия пользователя не делайте ни того, ни другого.`
const UNKNOWN = 'Не удалось прочитать HEAD: наличие CI не проверено.'

function declares(text: string): boolean {
  try {
    const external: unknown = JSON.parse(text)?.ci?.external
    return typeof external === 'string' && external.trim() !== ''
  } catch {
    return false
  }
}

export async function checkCi(ports: Ports): Promise<Verdict> {
  const listing = await ports.git(LIST)
  if (listing === undefined) return { warning: UNKNOWN }
  const files = listing.split('\0')
  if (files.some(file => CI_FILE.test(file))) return {}
  if (!files.includes(CONFIG)) return { problem: NO_CI }
  const config = await ports.git(['show', `HEAD:${CONFIG}`])
  if (config === undefined) return { warning: UNKNOWN }
  return declares(config) ? {} : { problem: NO_CI }
}
