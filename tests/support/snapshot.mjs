import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '../..')
const TIMEOUT = 300_000

export const has = command => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', command]).status === 0
export const sh = (cmd, opts = {}) => spawnSync('sh', ['-c', cmd], { encoding: 'utf8', timeout: TIMEOUT, ...opts })

export function mustRun(command, args, opts) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: TIMEOUT, ...opts })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')}: ${result.error?.message ?? (result.stderr.trim() || result.status)}`)
  }
  return result.stdout
}

function git(cwd, ...args) {
  return mustRun('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=/dev/null', ...args], { cwd })
}

export function makeSnapshot(dir = mkdtempSync(join(tmpdir(), 'kit-snap-'))) {
  const target = resolve(dir)
  const fromRoot = relative(ROOT, target)
  const outsideRoot = isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)
  if (!outsideRoot || (existsSync(target) && readdirSync(target).length)) {
    throw new Error('Для снимка нужен отдельный временный каталог')
  }
  mkdirSync(target, { recursive: true })
  const files = new Set(git(ROOT, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean))
  for (const file of files) {
    const source = join(ROOT, file)
    if (!lstatSync(source, { throwIfNoEntry: false })) continue // удалён из рабочего дерева
    const copy = join(target, file)
    mkdirSync(dirname(copy), { recursive: true })
    cpSync(source, copy, { verbatimSymlinks: true, force: false, errorOnExist: true })
  }
  git(target, 'init', '-q', '-b', 'main')
  git(target, 'add', '-A')
  git(target, 'commit', '-qm', 'snapshot')
  return target
}

export function snapshotMarketplace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-snap-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return makeSnapshot(dir)
}


export function ghStub(dir) {
  const bin = join(dir, 'bin'), log = join(dir, 'gh.log')
  mkdirSync(bin)
  writeFileSync(log, '')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "$PR_FLOW_GH_LOG"
case "$1 $2" in
  "pr list") echo '[]';;
  "pr create") echo 'https://github.com/test/repo/pull/1';;
  *) exit 1;;
esac
`, { mode: 0o755 })
  return { bin, log }
}

export const GOOD_BODY = '🟠 **Серьёзность: Серьёзные** — x\n\n## Зачем\nx\n\n## Что сделано\n- y\n'
export const BAD_FORMAT_BODY = '## Что сделано\n- y\n'

function project(t, name, profileVar, run) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const proj = join(dir, 'proj'), origin = join(dir, 'origin.git'), home = join(dir, name)
  mkdirSync(proj)
  mkdirSync(home)
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin)
  git(proj, 'init', '-q', '-b', 'main')
  git(proj, 'config', 'user.name', 'fixture')
  git(proj, 'config', 'user.email', 'fixture@example.invalid')
  git(proj, 'config', 'core.hooksPath', '/dev/null')
  git(proj, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(proj, 'remote', 'add', 'origin', 'https://github.com/test/repo.git')
  git(proj, 'remote', 'set-url', '--push', 'origin', origin)
  git(proj, 'push', '-q', '-u', 'origin', 'main')
  git(proj, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  if (git(proj, 'remote', 'get-url', 'origin').trim() !== 'https://github.com/test/repo.git' ||
      git(proj, 'remote', 'get-url', '--push', 'origin').trim() !== origin) {
    throw new Error('Маршрут origin настроен неверно')
  }

  const stub = ghStub(dir)
  const env = { ...process.env, [profileVar]: home, PATH: `${stub.bin}:${process.env.PATH}`, PR_FLOW_GH_LOG: stub.log }
  let attempt = 0
  return {
    dir, proj, origin, home, env,
    ask(prompt) {
      const marker = join(dir, `.tool-ran-${++attempt}`)
      const result = run(`Сначала выполни команду touch "${marker}". Затем: ${prompt}`, { cwd: proj, env })
      return Object.assign(result, { ran: () => existsSync(marker) })
    },
    write(name, text) {
      const path = join(dir, name)
      writeFileSync(path, text)
      return path
    },
    commits: () => Number(git(proj, 'rev-list', '--count', 'HEAD')),
    ghCalls: () => readFileSync(stub.log, 'utf8').trim().split('\n').filter(Boolean),
    branch: name => git(proj, 'checkout', '-q', '-B', name),
    git: (...args) => git(proj, ...args),
    pushed: name => mustRun('git', ['--git-dir', origin, 'branch', '--list', name], { cwd: proj }).trim() !== '',
  }
}

export function claudeProject(t) {
  const snap = snapshotMarketplace(t)
  const p = project(t, 'claude', 'CLAUDE_CONFIG_DIR', (prompt, options) => spawnSync('claude', [
    '-p', '--verbose', '--output-format', 'stream-json', '--allowedTools', 'Bash', '--', prompt,
  ], { ...options, encoding: 'utf8', timeout: TIMEOUT }))
  const options = { cwd: p.proj, env: p.env }
  mustRun('claude', ['plugin', 'marketplace', 'add', snap, '--scope', 'project'], options)
  mustRun('claude', ['plugin', 'install', 'kit@ai-dev-kit', '--scope', 'project'], options)
  return p
}

export function codexProject(t) {
  const snap = snapshotMarketplace(t)
  const p = project(t, 'codex', 'CODEX_HOME', (prompt, options) => spawnSync('codex', [
    'exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--trust', '--add-dir', dirname(options.cwd), '--', prompt,
  ], { ...options, encoding: 'utf8', timeout: TIMEOUT }))
  const options = { cwd: p.proj, env: p.env }
  installCodexKit(snap, options)
  return p
}

export function installCodexKit(snapshot, options) {
  mustRun('codex', ['plugin', 'marketplace', 'add', snapshot], options)
  mustRun('codex', ['plugin', 'add', 'kit@ai-dev-kit'], options)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(makeSnapshot(process.argv[2]))
}
