import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KIT, kitInstall, sh, treeSnapshot, write, kitCopyProject } from './doctor-support.mts'

const ANGULAR = { 'package.json': '{"dependencies":{"@angular/core":"^17.0.0"}}' }

// Текущая последовательность установщиков — порядок setup.sh до C2: хуки, pre-push,
// миграция, плагины, зависимости, defaults, Codex-ветка, OpenCode-ветка, импорт в CLAUDE.md.
function currentInstallerSequence(root: string): void {
  sh(root, 'rules/hooks/remove-commit-rules.sh')
  sh(root, 'rules/hooks/install-kit-sync.sh')
  sh(root, 'rules/hooks/install-flow-guard.sh')
  sh(root, 'rules/hooks/install-pre-push.sh')
  sh(root, 'mods/migrate-legacy-skills.sh')
  sh(root, 'mods/install-mods.sh', 'kit', 'quick-actions', 'pr-flow', 'angular-best-practices')
  sh(root, 'dependencies/install.sh')
  sh(root, 'defaults/install-dev-conventions.sh')
  write(root, 'CLAUDE.md', `\n@${KIT}/rules/RULES.md\n`)
  sh(root, 'rules/build-agents-md.sh')
  sh(root, 'mods/install-codex-plugins.sh', 'kit', 'angular-best-practices')
  sh(root, 'rules/hooks/install-flow-guard.sh', '--codex')
  sh(root, 'mods/install-opencode.sh')
}

test('I1 дерево после kit install совпадает с текущей последовательностью установщиков', () => {
  const adapterPath = kitCopyProject(ANGULAR)
  const installerPath = kitCopyProject(ANGULAR)
  const installed = kitInstall(adapterPath, ['--agents', 'claude,codex,opencode'])
  assert.equal(installed.code, 0, `${installed.stdout}\n${installed.stderr}`)
  currentInstallerSequence(installerPath)
  assert.deepEqual(treeSnapshot(adapterPath), treeSnapshot(installerPath))
})
