import { closeSync, openSync, readSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'
import { helpTree, parseArgs } from './args.mts'
import { renderJson, renderText } from '../src/render.mts'
import { loadAdapterCatalog } from '../src/adapter-catalog.mts'
import { generate } from '../src/write-generated.mts'
import { validate } from '../src/validate.mts'
import { doctor } from '../src/doctor/doctor.mts'
import { install, type InstallContext } from '../src/install/install.mts'
import { setup } from '../src/setup.mts'
import { status } from '../src/status/status.mts'
import { parseAgentList, UpdateBlocked } from '../src/update-config.mts'
import type { Agent } from '../src/types.mts'
import { saveJira, renderJiraOptions, type JiraNeed, type JiraQuestion, type JiraReply } from '../src/jira-choice.mts'
import { systemRunner, update, type Runner } from '../src/update.mts'

export type DispatchResult = { code: 0 | 1 | 2; stdout: string; stderr: string }

function readTtyLine(question: string): string {
  let fd: number
  try {
    // Читаем /dev/tty, а не stdin: под `curl | bash` stdin занят самим скриптом — тот же контракт, что у setup.sh до C2.
    fd = openSync('/dev/tty', 'r')
  } catch (error) {
    throw new UpdateBlocked(`нет управляющего терминала: ${(error as Error).message}`)
  }
  try {
    writeSync(1, question)
    let line = ''
    const byte = Buffer.alloc(1)
    while (readSync(fd, byte, 0, 1, null) === 1 && byte[0] !== 0x0a) line += byte.toString()
    return line
  } catch (error) {
    throw new UpdateBlocked(`не удалось прочитать ответ терминала: ${(error as Error).message}`)
  } finally {
    closeSync(fd)
  }
}

function promptAgents(agents: Agent[]): Agent[] {
  const line = readTtyLine(`Для каких агентов ставить кит? (${agents.join(', ')}; Enter — для всех): `)
  if (!line.trim()) return agents
  return parseAgentList(line, 'ответ')
}

function promptJira(question: JiraQuestion): JiraReply | null {
  const answer = readTtyLine(`${renderJiraOptions(question).join('\n')}\nответ (Enter — пропустить): `).trim()
  if (!answer) return null
  const ask = (need: JiraNeed, text: string) => answer !== 'no' && question.needs.includes(need) ? readTtyLine(text).trim() : ''
  return { answer, url: ask('url', 'Адрес Jira: ') || undefined, prefix: ask('prefix', 'Префикс тикетов (например ABC): ') || undefined }
}

// Интерактивность определяется наличием терминала, а не форматом вывода (спека C2).
const defaultInstallContext = (): InstallContext => ({
  tty: process.stdout.isTTY === true,
  prompt: promptAgents,
  promptJira,
})

export function dispatch(argv: string[], cwd: string, runner: Runner = systemRunner, ctx: InstallContext = defaultInstallContext()): DispatchResult {
  const parsed = parseArgs(argv)
  if (!parsed.ok) return { code: 2, stdout: '', stderr: `${parsed.message}\n` }
  if (parsed.command === 'help') return { code: 0, stdout: `${helpTree()}\n`, stderr: '' }
  if (parsed.command === 'install') {
    return install({ cwd, text: parsed.text, agents: parsed.agents }, runner, ctx)
  }
  if (parsed.command === 'jira') {
    const top = runner.run('git', ['rev-parse', '--show-toplevel'], cwd)
    if (top.code !== 0) return { code: 2, stdout: '', stderr: 'это не git-репозиторий\n' }
    try {
      saveJira(top.stdout.trim(), { answer: parsed.answer!, url: parsed.url, prefix: parsed.prefix })
    } catch (error) {
      if (!(error instanceof UpdateBlocked)) throw error
      return { code: 2, stdout: '', stderr: `${error.message}\n` }
    }
    return { code: 0, stdout: 'записано в .claude/dev-conventions.json\n', stderr: '' }
  }
  if (parsed.command === 'setup') return setup({ cwd, text: parsed.text }, runner)
  if (parsed.command === 'status') return status({ cwd, text: parsed.text, agents: parsed.agents }, runner)
  if (parsed.command === 'update') {
    const { text, agents, fromSha, preview, rollback } = parsed
    return update({ cwd, text, agents, fromSha, preview, rollback }, runner)
  }
  if (parsed.command === 'doctor') return doctor({ cwd, text: parsed.text, agents: parsed.agents }, runner)
  const root = resolve(cwd, parsed.repoRoot ?? '.')
  if (parsed.command === 'adapters') {
    const catalog = loadAdapterCatalog(root)
    if (!catalog.ok) return { code: 2, stdout: '', stderr: `${catalog.message}\n` }
    const lines = catalog.adapters.map(({ id, name, status }) => [id, name, status].join('\t'))
    const stdout = parsed.text
      ? lines.map(line => line + '\n').join('')
      : JSON.stringify(catalog.adapters, null, 2) + '\n'
    return { code: 0, stdout, stderr: '' }
  }
  const report = parsed.command === 'generate' ? generate(root, parsed.check) : validate(root)
  return { code: report.code, stdout: parsed.text ? renderText(report) : renderJson(report), stderr: '' }
}
