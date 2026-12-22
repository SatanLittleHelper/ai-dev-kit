import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import type { TestContext } from 'node:test'
import { run } from '../../forgejo/cli/run.mts'
import { CliError } from '../../forgejo/cli/draft.mts'
import { createForgejo } from '../../forgejo/src/provider.mts'
import { checkBody, checkCommand } from '../src/check.ts'
import type { Ports } from '../src/check.ts'
import { guardDraft, nodePorts } from '../src/node.ts'

const CONFIG = '.claude/dev-conventions.json'
const WORKFLOW = '.github/workflows/test.yml'
const body = '🟢 **Серьёзность: Лёгкие** — причина\n\n## Что сделано\n- y\n'
const CREATE = 'gh pr create --base main --body-file b.md'

// Репозиторий в памяти: файлы `HEAD` и их содержимое. Пути вне списка `ls-tree` отсекает сама проверка.
const head = (files: Record<string, string>, text = body): Ports => ({
  git: async args => {
    if (args[0] === 'ls-tree') {
      const roots = args.slice(args.indexOf('--') + 1)
      return Object.keys(files).filter(file => roots.some(root => file === root || file.startsWith(`${root}/`))).join('\0')
    }
    if (args[0] === 'show') return files[String(args[1]).slice('HEAD:'.length)]
    if (args[0] === 'branch') return 'feature'
    if (args[0] === 'diff') return ''
    return undefined
  },
  readFile: async () => text,
})

const declared = (external: unknown): Record<string, string> => ({ [CONFIG]: JSON.stringify({ ci: { external } }) })
const problemOf = async (ports: Ports, command = CREATE) => (await checkCommand(ports, command)).problem

describe('признак CI', () => {
  test('U1 каждый вид файла CI даёт пропуск', async () => {
    for (const file of [
      '.github/workflows/a.yml', '.github/workflows/a.yaml', '.forgejo/workflows/a.yml', '.gitea/workflows/a.yml', '.gitlab-ci.yml',
    ]) assert.equal(await problemOf(head({ [file]: '' })), undefined, file)
  })

  test('U2 посторонние файлы не считаются CI', async () => {
    const files = { '.github/dependabot.yml': '', '.github/workflows/README.md': '', 'docs/.gitlab-ci.yml': '' }
    assert.match(await problemOf(head(files)) ?? '', /CI в проекте не найден/)
  })

  test('U3 объявление внешнего CI даёт пропуск', async () => {
    assert.equal(await problemOf(head(declared('Jenkins: job app-pr'))), undefined)
  })

  test('U4 негодное объявление не считается', async () => {
    for (const files of [declared('  '), declared(1), declared({ job: 'x' }), { [CONFIG]: '{' }, { [CONFIG]: 'null' }]) {
      assert.match(await problemOf(head(files)) ?? '', /CI в проекте не найден/, files[CONFIG])
    }
  })

  test('U5 локальные настройки не объявляют CI', async () => {
    const files = { '.claude/dev-conventions.local.json': JSON.stringify({ ci: { external: 'Jenkins' } }) }
    assert.match(await problemOf(head(files)) ?? '', /CI в проекте не найден/)
  })

  test('U6 сломанные настройки не мешают найти workflow', async () => {
    assert.equal(await problemOf(head({ [CONFIG]: '{', [WORKFLOW]: '' })), undefined)
  })

  test('U7 сообщение называет причину и оба выхода', async () => {
    const problem = await problemOf(head({})) ?? ''
    for (const part of ['CI в проекте не найден', '.github/workflows', 'ci.external', 'закоммитьте']) assert.ok(problem.includes(part), part)
  })

  test('U8 отказ по CI раньше замечаний к описанию', async () => {
    for (const command of [CREATE, 'gh pr create --fill']) {
      assert.match(await problemOf(head({}, 'без разделов'), command) ?? '', /^CI в проекте не найден/, command)
    }
  })

  test('U9 прочие команды не затронуты', async () => {
    for (const command of ['git push -u origin feature', 'git status', 'gh pr list', 'git commit -m "x"']) {
      assert.equal(await problemOf(head({}), command), undefined, command)
    }
  })

  test('U10 git не отвечает — пропуск с предупреждением', async () => {
    const verdict = await checkBody({ git: async () => undefined, readFile: async () => body }, body, 'main')
    assert.equal(verdict.problem, undefined)
    assert.match(verdict.warning ?? '', /наличие CI не проверено/)

    // Настройки есть в `HEAD`, но прочитать их не удалось: это тоже сбой, а не отсутствие CI.
    const listed = head(declared('Jenkins'))
    const broken = await checkBody({ ...listed, git: async args => (args[0] === 'show' ? undefined : listed.git(args)) }, body, 'main')
    assert.equal(broken.problem, undefined)
    assert.match(broken.warning ?? '', /наличие CI не проверено/)
  })
})

const temp = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-flow ci '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd })
const put = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}
const commit = (dir: string) => {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'ci')
}
const repo = (t: TestContext): string => {
  const dir = temp(t)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init')
  put(dir, 'b.md', body)
  return dir
}

describe('признак CI в настоящем репозитории', () => {
  for (const [name, path, text] of [
    ['I1 незакоммиченный workflow не считается', WORKFLOW, 'on: pull_request\n'],
    ['I2 незакоммиченное объявление не считается', CONFIG, '{"ci":{"external":"Jenkins"}}'],
  ] as const) {
    test(name, async t => {
      const dir = repo(t)
      put(dir, path, text)
      assert.match(await problemOf(nodePorts(dir)) ?? '', /CI в проекте не найден/)
      commit(dir)
      assert.equal(await problemOf(nodePorts(dir)), undefined)
    })
  }

  test('I3 запуск из подпапки даёт тот же результат', async t => {
    const dir = repo(t)
    put(dir, WORKFLOW, '')
    commit(dir)
    put(dir, 'src/deep/b.md', body)
    assert.equal(await problemOf(nodePorts(join(dir, 'src/deep'))), undefined)
  })
})

describe('Forgejo CLI', () => {
  const created = { number: 12, html_url: 'https://git.example.org/team/app/pulls/12' }
  const create = async (t: TestContext, dir: string) => {
    const calls: string[] = [], err: string[] = []
    const previous = process.cwd()
    process.chdir(dir)
    try {
      const code = await run(['pr', 'create', '--file', 'draft.json', '--confirm'], {
        out: () => {}, err: text => err.push(text),
        env: name => name === 'GITEA_TOKEN' ? 'token' : undefined,
        remoteUrl: () => 'git@git.example.org:team/app.git',
        readFile: () => JSON.stringify({ base: 'main', head: 'topic', title: 'Change', body }),
        createProvider: config => createForgejo({
          ...config,
          sleep: async () => {},
          http: async url => {
            calls.push(url)
            return { status: 201, ok: true, headers: {}, text: JSON.stringify(created) }
          },
        }),
        beforeCreate: guardDraft(CliError),
      })
      return { code, calls, err }
    } finally {
      process.chdir(previous)
    }
  }

  test('I4 при сбое git предупреждает и создаёт PR', async t => {
    const stderr: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: unknown) => {
      stderr.push(String(chunk))
      return true
    })
    const { code, calls } = await create(t, temp(t))
    assert.equal(code, 0)
    assert.equal(calls.length, 1)
    assert.match(stderr.join(''), /наличие CI не проверено/)
  })

  test('I8 не создаёт PR без CI', async t => {
    const dir = repo(t)
    const refused = await create(t, dir)
    assert.notEqual(refused.code, 0)
    assert.match(refused.err.join(''), /CI в проекте не найден/)
    assert.deepEqual(refused.calls, [])
    put(dir, WORKFLOW, '')
    commit(dir)
    const passed = await create(t, dir)
    assert.equal(passed.code, 0)
    assert.equal(passed.calls.length, 1)
  })
})
