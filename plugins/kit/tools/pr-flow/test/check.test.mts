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

describe('сообщение коммита', () => {
  const feature = ports({ [BRANCH]: 'feature' })
  const problemOf = async (command: string) => (await checkCommand(feature, command)).problem

  test('U14 подписи отклоняются', async () => {
    for (const command of [
      'git commit -m "x Co-Authored-By: A <a@b>"',
      'git add -A\ngit commit -m "x" -m "Claude-Session: 1"',
      'rtk git commit -m "x co-authored-by: a"',
    ]) assert.match(await problemOf(command) ?? '', /Co-Authored-By/, command)
  })

  test('U15 несколько строк отклоняются', async () => {
    for (const command of [
      'git commit -m "$(cat <<\'EOF\'\nПервая\nВторая\nEOF\n)"',
      'git commit -m "Первая\nВторая"',
      'git commit -m "Первая" -m "Вторая"',
      'git commit -am"Первая" --message=Вторая',
    ]) assert.match(await problemOf(command) ?? '', /одна строка/i, command)
  })

  test('U16 обычный коммит проходит', async () => {
    for (const command of [
      'git commit -m "Одна строка"',
      'git commit -m "Одна строка\n\n"',
      'git commit',
      'git commit -m "x" && git tag -a v1 -m "метка"',
      'git commit -m "$(cat <<\'EOF\'\nОдна "цитата"\nEOF\n)"',
    ]) assert.equal(await problemOf(command), undefined, command)
  })

  test('чужие части команды не относятся к сообщению', async () => {
    for (const command of [
      'git commit -m "x" && cat > n.md <<EOF\nline1\nline2\nEOF',
      'git commit -m "x" && gh issue comment 1 -b "$(cat <<\'EOF\'\na\nb\nEOF\n)"',
      'git commit -m "x" && git log --grep=Co-Authored-By',
      'git commit -m "x" # -m y',
      'git commit -unormal -m "x"',
      'git commit -Smykey -m "x"',
    ]) assert.equal(await problemOf(command), undefined, command)
  })

  test('перенос строки, then и -F - не обходят проверку', async () => {
    for (const command of [
      'git commit -m a \\\n  -m b',
      'if true; then git commit -m a -m b; fi',
      'git commit -F - <<\'EOF\'\nПервая\nВторая\nEOF',
      'git commit -m a -m b && cat > n <<EOF\none\nEOF',
    ]) assert.match(await problemOf(command) ?? '', /одна строка/i, command)
  })

  test('U17 текст про коммит не считается коммитом', async () => {
    assert.equal(await problemOf('echo "git commit -m x Co-Authored-By"'), undefined)
  })
})
