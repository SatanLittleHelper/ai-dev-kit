import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Ports } from '../src/check.ts'
import { checkCommand } from '../src/check.ts'

const HEAD = 'symbolic-ref --short refs/remotes/origin/HEAD'
const NAMES = 'diff --name-status -M origin/main...HEAD'
const BRANCH = 'branch --show-current'
const body = '🟢 **Серьёзность: Лёгкие** — причина\n\n## Что сделано\n- y\n'
const CREATE = 'gh pr create --base main --body-file b.md'

const ports = (git: Record<string, string>, text = body): Ports => ({
  git: async args => git[args.join(' ')],
  readFile: async () => text,
})

describe('ядро pr-flow', () => {
  test('U1 коммит в default-ветке origin отклоняется', async () => {
    const verdict = await checkCommand(ports({ [BRANCH]: 'develop', [HEAD]: 'origin/develop' }), 'git commit -m "x"')
    assert.match(verdict.problem ?? '', /trunk/)
  })

  test('U2 префикс rtk не обходит запрет', async () => {
    for (const command of ['rtk git commit -m "x"', 'rtk proxy git commit -m "x"', 'cd . && rtk git commit -m "x"']) {
      assert.match((await checkCommand(ports({ [BRANCH]: 'main' }), command)).problem ?? '', /trunk/, command)
    }
  })

  test('U3 git -C пропускается, git -c нет', async () => {
    const main = ports({ [BRANCH]: 'main' })
    assert.equal((await checkCommand(main, 'git -C ../other commit -m x')).problem, undefined)
    assert.match((await checkCommand(main, 'git -c a=b commit -m x')).problem ?? '', /trunk/)
    assert.match((await checkCommand(main, 'git -C ../other status && git commit -m x')).problem ?? '', /trunk/)
    for (const command of ['git -c example.setting=-C commit -m x', 'git -C "" commit -m x']) {
      assert.match((await checkCommand(main, command)).problem ?? '', /trunk/, command)
    }
  })

  test('U4 без диффа формат всё равно проверяется', async () => {
    assert.match((await checkCommand(ports({}, 'без строки'), CREATE)).problem ?? '', /Первая строка/)
  })

  test('U5 без диффа корректное описание проходит с предупреждением', async () => {
    const verdict = await checkCommand(ports({}), CREATE)
    assert.equal(verdict.problem, undefined)
    assert.match(verdict.warning ?? '', /Не удалось/)
  })

  test('U6 сбой диффа миграций не отменяет границу', async () => {
    const verdict = await checkCommand(ports({ [NAMES]: 'M\tdb/migrations/1.sql' }), CREATE)
    assert.match(verdict.problem ?? '', /Серьёзные/)
  })

  test('U7 сбой диффа package.json оставляет границу по списку', async () => {
    const verdict = await checkCommand(ports({ [NAMES]: 'M\tpackage.json' }), CREATE)
    assert.match(verdict.problem ?? '', /Средние/)
  })
})
