import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { SUBMODULE } from '../update-config.mts'
import { ESLINT_OPENER, PRETTIER_OPENER, applyBlocks, type Blocks } from './blocks.mts'
import { readPackage, scan, type Stack, type Workspace } from './workspace.mts'
import { prepareDelivery, publishDelivery } from './delivery.mts'

export type FileResult = { path: string; status: 'created' | 'updated' | 'unchanged' | 'manual'; reason?: string }
export type LintReport = { status: 'ok' | 'skipped'; reason?: string; files: FileResult[]; install: string[]; unsupported: string[] }

type RuleSet = 'typescript' | Stack
type Planned = { abs: string; text?: string; result: FileResult }

// Первым идёт `.mjs`: только его автоподключение умеет править и создавать.
const configNames = (base: string) => ['mjs', 'js', 'cjs', 'ts', 'mts', 'cts'].map(ext => `${base}.${ext}`)
const ESLINT_NAMES = configNames('eslint.config')
const PRETTIER_NAMES = configNames('prettier.config')
const FACTORY: Record<RuleSet, string> = { typescript: 'kitTypescript', angular: 'kitAngular', nestjs: 'kitNestjs' }
const skipped = (reason: string): LintReport => ({ status: 'skipped', reason, files: [], install: [], unsupported: [] })

const posixRelative = (from: string, to: string) => relative(from, to).replaceAll('\\', '/')

// — пред-валидация гейта наборов (проблема фидбека: шаг не должен писать конфиг, который заведомо упадёт при загрузке)

type EslintGate = { isSupported: (version: string) => boolean; label: string; hint: string }

// Наборы проверяют версию при загрузке конфига; шаг не вправе писать конфиг, который заведомо на ней упадёт.
// Спрашиваем тот же модуль submodule'а — единственный источник правды; в старой копии кита его нет
// (бросает require): пред-валидация невозможна, шаг ведёт себя как раньше.
function kitEslintGate(kit: string): EslintGate | undefined {
  try {
    const mod = createRequire(import.meta.url)(join(kit, 'configs/lint/eslint-version.mjs')) as {
      isSupportedEslint: (version: string) => boolean
      supportedEslintLabel: string
      installEslintHint: string
    }
    return { isSupported: mod.isSupportedEslint, label: mod.supportedEslintLabel, hint: mod.installEslintHint }
  } catch {
    return undefined
  }
}

// Фактически установленная версия eslint; undefined — не установлен (недостающие зависимости закрывает installHints).
function installedEslintVersion(root: string): string | undefined {
  try {
    const path = createRequire(join(root, 'package.json')).resolve('eslint/package.json')
    return (JSON.parse(readFileSync(path, 'utf8')) as { version?: string }).version
  } catch {
    return undefined
  }
}

function importPath(fromDir: string, file: string): string {
  const path = posixRelative(fromDir, file)
  // Спецификатор относительного импорта обязан начинаться с `./` или `../`; путь к скрытому каталогу
  // (`.claude/...`) начинается с точки, но спецификатором не является, поэтому добавляем префикс.
  return path.startsWith('./') || path.startsWith('../') ? path : `./${path}`
}

function eslintBlocks(dir: string, root: string, kit: string, sets: RuleSet[], withBase: boolean): Blocks {
  const rootPath = posixRelative(dir, root) || '.'
  return {
    imports: [
      "import { fileURLToPath as kitFileURLToPath } from 'node:url';",
      ...sets.map(set => `import { ${set} as ${FACTORY[set]} } from '${importPath(dir, join(kit, 'configs/lint', `${set}.mjs`))}';`),
      ...(withBase ? [`import kitBase from '${importPath(dir, join(root, 'eslint.config.mjs'))}';`] : []),
      '',
      `const kitRoot = kitFileURLToPath(new URL('${rootPath}/', import.meta.url));`,
    ],
    rules: [...(withBase ? ['...kitBase,'] : []), ...sets.map(set => `...${FACTORY[set]}(kitRoot),`)],
  }
}

function manual(ws: Workspace, path: string, reason: string): Planned {
  return { abs: join(ws.root, path), result: { path, status: 'manual', reason } }
}

function planFile(ws: Workspace, dir: string, names: string[], template: string, opener: RegExp, blocks: (withBase: boolean) => Blocks, extendsRoot: boolean, known: Blocks[]): Planned {
  const existing = names.find(name => existsSync(join(dir, name)))
  const file = existing ?? names[0]
  const path = relative(ws.root, join(dir, file))
  if (existing && existing !== names[0]) {
    return manual(ws, path, `форма ${existing} не поддерживается автоподключением: добавьте наборы кита вручную по README`)
  }
  const abs = join(ws.root, path)
  const source = existing ? readFileSync(abs, 'utf8') : template
  // Допускаем только целые варианты, которые действительно создаёт генератор, или пустые маркеры.
  const found = (['imports', 'rules'] as const).map(kind => source.match(new RegExp(`// ai-dev-kit:${kind}:start\\r?\\n([\\s\\S]*?)// ai-dev-kit:${kind}:end`))?.[1].split(/\r?\n/).map(line => line.trim()).filter(Boolean))
  if (found[0] && found[1] && (found[0].length || found[1].length)) {
    const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b.map(line => line.trim()).filter(Boolean))
    if (!known.some(candidate => same(found[0]!, candidate.imports) && same(found[1]!, candidate.rules))) return manual(ws, path, 'управляемые блоки содержат неизвестные изменения: перенесите их за маркеры')
  }
  // kitBase остаётся в блоке, только если конфиг создан шагом (в чужом конфиге корневой набор решает владелец)
  const edited = applyBlocks(source, blocks(extendsRoot && (!existing || source.includes('...kitBase,'))), opener)
  if ('manual' in edited) return manual(ws, path, edited.manual)
  const status = !existing ? 'created' : edited.text === source ? 'unchanged' : 'updated'
  return { abs, text: edited.text, result: { path, status } }
}

function planEslint(ws: Workspace, kit: string, dir: string, sets: RuleSet[], extendsRoot: boolean): Planned {
  const variants: RuleSet[][] = [[], ['typescript'], ['angular'], ['nestjs'], ['typescript', 'angular'], ['typescript', 'nestjs'], ['angular', 'nestjs'], ['typescript', 'angular', 'nestjs']]
  const known = [kit, join(ws.root, SUBMODULE)].flatMap(source => variants.flatMap(variant => [false, true].map(base => eslintBlocks(dir, ws.root, source, variant, base))))
  return planFile(ws, dir, ESLINT_NAMES, 'export default [\n];\n', ESLINT_OPENER,
    withBase => eslintBlocks(dir, ws.root, kit, sets, withBase), extendsRoot, known)
}

function planPrettier(ws: Workspace, kit: string): Planned | undefined {
  if (!ws.deps.has('prettier')) return undefined
  const foreign = readdirSync(ws.root).find(name => /^\.prettierrc(\.|$)/.test(name))
    ?? (readPackage(ws.root)?.prettier !== undefined ? 'package.json' : undefined)
  if (foreign) {
    return manual(ws, 'prettier.config.mjs', `настройки Prettier лежат в ${foreign}: перенесите их в prettier.config.mjs после ...kitPrettier и удалите ${foreign}: после этого шаг сам подключит конфиг кита`)
  }
  const blocksFor = (source: string): Blocks => ({
    imports: [`import kitPrettier from '${importPath(ws.root, join(source, 'configs/prettier.mjs'))}';`],
    rules: ['...kitPrettier,'],
  })
  return planFile(ws, ws.root, PRETTIER_NAMES, 'export default {\n};\n', PRETTIER_OPENER, () => blocksFor(kit), false, [blocksFor(kit), blocksFor(join(ws.root, SUBMODULE))])
}

function installHints(ws: Workspace, used: Set<RuleSet>): string[] {
  const hints: string[] = []
  const base = [!ws.deps.has('eslint') && 'eslint@10', !ws.deps.has('typescript-eslint') && 'typescript-eslint'].filter(Boolean)
  if (base.length) hints.push(`npm install -D ${base.join(' ')}`)
  if (used.has('angular') && !ws.deps.has('angular-eslint')) hints.push('npm install -D angular-eslint')
  return hints
}

export function connectLintConfigs(root: string, kit: string = join(root, SUBMODULE)): LintReport {
  if (!existsSync(join(kit, 'configs/lint/typescript.mjs'))) return skipped('в submodule нет configs/lint: обновите кит')
  const ws = scan(root)
  if (!ws.deps.has('typescript')) return skipped('в проекте нет typescript')
  const delivery = prepareDelivery(root, kit)
  if (delivery.error) return { status: 'ok', files: [{ path: '.shared-rules', status: 'manual', reason: delivery.error }], install: [], unsupported: [] }
  const localKit = join(root, '.shared-rules')
  const planned: Planned[] = []
  const used = new Set<RuleSet>(['typescript'])
  if (!ws.children.length) {
    ws.rootStacks.forEach(stack => used.add(stack))
    planned.push(planEslint(ws, localKit, root, ['typescript', ...ws.rootStacks], false))
  } else {
    const rootPlan = planEslint(ws, localKit, root, ['typescript'], false)
    planned.push(rootPlan)
    // конфиг приложения расширяет корневой, только если тот есть или будет записан этим прогоном
    const rootReady = rootPlan.result.status !== 'manual'
    for (const child of ws.children) {
      if (child.ambiguous) {
        planned.push(manual(ws, join(child.rel, 'eslint.config.mjs'),
          'стек не распознан по своему package.json и project.json (в корне оба стека): подключите нужный набор вручную по README (маркеры ai-dev-kit, вставленные один раз, возвращают автоподключение)'))
      } else if (child.stacks.length) {
        child.stacks.forEach(stack => used.add(stack))
        planned.push(planEslint(ws, localKit, child.dir, child.stacks, rootReady))
      }
    }
  }
  const prettier = planPrettier(ws, localKit)
  if (prettier) planned.push(prettier)
  const missing = [...used].map(set => `configs/lint/${set}.mjs`).filter(path => !delivery.files![path])
  if (prettier && prettier.result.status !== 'manual' && !delivery.files!['configs/prettier.mjs']) missing.push('configs/prettier.mjs')
  for (const item of planned) {
    const source = item.text ?? (existsSync(item.abs) ? readFileSync(item.abs, 'utf8') : '')
    for (const match of source.matchAll(/['"]([^'"\n]*\.shared-rules\/[^'"\n]+)['"]/g)) {
      const path = relative(localKit, resolve(dirname(item.abs), match[1])).replaceAll('\\', '/')
      if (!path.startsWith('../') && !delivery.files![path] && !missing.includes(path)) missing.push(path)
    }
  }
  if (missing.length) {
    planned.push(manual(ws, '.shared-rules', `в источнике отсутствуют необходимые файлы: ${missing.join(', ')}`))
    for (const item of planned) if (item.result.status === 'created' || item.result.status === 'updated') item.result = { path: item.result.path, status: 'manual', reason: 'доставка не выполнена из-за отсутствующих файлов' }
    return { status: 'ok', files: planned.map(item => item.result), install: installHints(ws, used), unsupported: ws.unsupported }
  }
  const gate = kitEslintGate(kit)
  const installed = gate ? installedEslintVersion(root) : undefined
  if (gate && installed !== undefined && !gate.isSupported(installed)) {
    const reason = `наборы линта кита не поддерживают ESLint ${installed} (поддерживаемые версии: ${gate.label}): ${gate.hint} либо обновите кит; конфиги линтера не записаны`
    for (const item of planned) {
      if (!basename(item.result.path).startsWith('eslint.config.')) continue
      item.text = undefined
      item.result = { path: item.result.path, status: 'manual', reason }
    }
  }
  if (planned.some(item => item.result.status === 'manual') && existsSync(localKit)) {
    for (const item of planned) if (item.result.status === 'created' || item.result.status === 'updated') item.result = { path: item.result.path, status: 'manual', reason: 'изменение отложено до разрешения конфликтов' }
    planned.push(manual(ws, '.shared-rules', 'обновление копии остановлено: сначала разрешите manual в конфигурациях'))
    return { status: 'ok', files: planned.map(item => item.result), install: installHints(ws, used), unsupported: ws.unsupported }
  }
  publishDelivery(root, delivery.files!, planned.filter(item => item.text !== undefined && item.result.status !== 'unchanged' && item.result.status !== 'manual').map(item => ({ abs: item.abs, text: item.text! })))
  return { status: 'ok', files: planned.map(item => item.result), install: installHints(ws, used), unsupported: ws.unsupported }
}

export const lintNotes = (report: LintReport): string[] => [
  ...report.files.filter(file => file.status === 'manual').map(file => `${file.path}: ${file.reason}`),
  ...report.unsupported.map(glob => `шаблон workspaces «${glob}» не поддержан: наборы стека для таких приложений подключите вручную по README`),
  ...report.install.map(line => `установите зависимости: ${line}`),
]

export const renderLint = (report: LintReport): string => report.files.map(file => `${file.status}: ${file.path}`).join('\n')
