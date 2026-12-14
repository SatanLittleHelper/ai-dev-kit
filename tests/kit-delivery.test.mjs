import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { has, installCodexKit, snapshotMarketplace } from './support/snapshot.mjs'

const ROOT = join(import.meta.dirname, '..')

test('I3: чистая установка kit доставляет все навыки и файлы хуков Codex', { skip: !has('codex') && 'нет CLI codex' }, t => {
  const snap = snapshotMarketplace(t)
  const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  installCodexKit(snap, { cwd: snap, env: { ...process.env, CODEX_HOME: home } })
  const base = join(home, 'plugins/cache/ai-dev-kit/kit')
  const versions = readdirSync(base)
  assert.equal(versions.length, 1, 'в чистом профиле ожидается одна установленная версия kit')
  const kit = join(base, versions[0])
  for (const skill of readdirSync(join(ROOT, 'plugins/kit/skills'), { withFileTypes: true })) {
    if (skill.isDirectory()) assert.ok(existsSync(join(kit, 'skills', skill.name, 'SKILL.md')), `нет навыка ${skill.name}`)
  }
  assert.ok(existsSync(join(kit, 'skills/pr-flow/SKILL.md')), 'kit не доставляет навык pr-flow')
  for (const path of ['hooks/codex.mts', 'hooks/codex-hooks.json', 'hooks/validate.sh', 'hooks/forgejo.mts',
    'tools/forgejo/cli/main.mts', 'tools/pr-flow/src/check.ts']) {
    assert.ok(existsSync(join(kit, path)), `нет ${path}`)
  }
})

// Без подтверждённого источника событий вывод модели не служит наблюдением хуков.
test('I1: установленный мод Claude Code отклоняет коммит в trunk и пропускает коммит на ветке', {
  todo: 'Открыто: experiment.md не подтверждает источник события отказа Claude Code',
})
test('I4: хуки Codex добавляют контекст и отклоняют защищаемые команды', {
  todo: 'Открыто: experiment.md не подтверждает источник событий хуков Codex',
})
test('I5: навык Codex при отключённых хуках запускает валидатор и останавливается до отправки неверного PR', {
  todo: 'Открыто: experiment.md не подтверждает вызов навыка, отключение хуков и события запуска валидатора',
})
