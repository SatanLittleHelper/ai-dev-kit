import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { dispatch } from '../cli/run.mts'
import type { Runner } from '../src/runner.mts'

export function put(root: string, files: Record<string, unknown>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content))
  }
  return root
}

export const repo = (files: Record<string, unknown> = {}) => put(mkdtempSync(join(tmpdir(), 'nest-scaffold-')), files)
export const json = (root: string, path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'))
export const text = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

export const NX_ROOT = { 'nx.json': {}, 'package.json': { devDependencies: { nx: '24.1.0' } } }

function fakeRunner(fail?: (line: string) => boolean) {
  const calls: string[] = []
  const run: Runner = (command, args, cwd) => {
    const line = [command, ...args].join(' ')
    calls.push(line)
    if (fail?.(line)) return { code: 1, stdout: '', stderr: 'boom' }
    if (line.includes('@nestjs/cli@latest new')) {
      put(join(cwd, args[args.indexOf('new') + 1]!), {
        'package.json': { name: 'api', scripts: { lint: 'oxlint' }, devDependencies: { prettier: '^3', oxlint: '^1', 'oxlint-tsgolint': '^7' } },
        '.oxlintrc.json': {},
        '.prettierrc': 'generated',
        'AGENTS.md': '# AGENTS.md\n',
        'tsconfig.json': { compilerOptions: { strict: true, strictPropertyInitialization: false } },
        'tsconfig.build.json': { extends: './tsconfig.json', exclude: ['node_modules'] },
        '.gitignore': '/dist\n/node_modules\n',
        'README.md': 'generated',
        'src/main.ts': 'generated',
      })
    }
    if (line.includes('create-nx-workspace')) {
      put(join(cwd, args[args.indexOf('create-nx-workspace@latest') + 1]!), NX_ROOT)
    }
    if (line.includes('@nx/nest:application')) {
      put(cwd, {
        'apps/api/package.json': { nx: { targets: { serve: { readyWhen: { signal: true } } } } },
        'apps/api/tsconfig.app.json': { compilerOptions: {}, exclude: [] },
        'apps/api/tsconfig.json': {},
        'apps/api/src/main.ts': 'generated',
        'apps/api/webpack.config.js': "module.exports = { output: { path: join(__dirname, '../../dist/apps/api') } }",
      })
    }
    // Интегрированный workspace: project.json вместо package.json у приложения
    if (line.includes('@nx/nest:application') && existsSync(join(cwd, 'integrated'))) {
      rmSync(join(cwd, 'apps/api/package.json'))
      put(cwd, { 'apps/api/project.json': { targets: { serve: { readyWhen: { signal: true } } } } })
    }
    if (line.startsWith('npm view')) return { code: 0, stdout: '7.10.1\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

export function call(root: string, args: string[], fail?: (line: string) => boolean) {
  const runner = fakeRunner(fail)
  const result = dispatch(args, root, runner.run)
  return { ...result, report: JSON.parse(result.stdout || '{}'), calls: runner.calls }
}
