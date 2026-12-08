import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'

// Решения принимают те же скрипты, что и хуки Claude Code и Codex; здесь только перевод событий OpenCode.
export type Script = 'flow-guard.js' | 'kit-sync.js'
export type Run = (script: Script, event: Record<string, unknown>) => Promise<Answer | undefined>
type Answer = {
  decision?: string
  reason?: string
  systemMessage?: string
  hookSpecificOutput?: { additionalContext?: string; permissionDecision?: string; permissionDecisionReason?: string }
}

type System = { type: 'text'; text: string }
type Stored = { id: string; type: string }
type Context = {
  location: { directory: string }
  session: {
    hook: (name: string, handler: (event: never) => unknown) => Promise<unknown>
    synthetic: (input: { sessionID: string; text: string }) => Promise<unknown>
    context: (input: { sessionID: string }) => Promise<readonly Stored[]>
    get: (input: { sessionID: string }) => Promise<{ parentID?: string } | undefined>
  }
  tool: { hook: (name: string, handler: (event: never) => unknown) => Promise<unknown> }
}

const TIMEOUT_MS = 10_000
// Заведомо шире того, что отклоняет flow-guard: остальные команды не стоят запуска процесса.
const MAY_PUBLISH = /push|create|pulls/
const UNPROTECTED = 'ai-dev-kit: в этой версии OpenCode нет хука experimental.idle — остановка хода не защищена, не заканчивай ход посреди стадии task-flow.'

export const nodeRun = (kitRoot: string, directory: string): Run => (script, event) =>
  new Promise(done => {
    // Именно node из PATH: внутри OpenCode process.execPath — его собственный бинарник.
    // kit-sync берёт проект из CLAUDE_PROJECT_DIR: чужое значение из окружения увело бы его в другой каталог.
    const { CLAUDE_PROJECT_DIR: _, ...env } = process.env
    const cwd = typeof event.cwd === 'string' ? event.cwd : directory
    const args = [join(kitRoot, 'rules/hooks', script), ...(script === 'kit-sync.js' ? ['--agent', 'opencode'] : [])]
    const child = execFile('node', args, { cwd, env, timeout: TIMEOUT_MS }, (error, stdout) => {
      try {
        done(error ? undefined : JSON.parse(stdout) as Answer)
      } catch {
        done(undefined)
      }
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify(event))
  })

export async function register(ctx: Context, run: Run): Promise<void> {
  const directory = ctx.location.directory
  // Поломка проверки не должна останавливать работу пользователя.
  const ask = (script: Script, event: Record<string, unknown>) =>
    run(script, { cwd: directory, ...event }).catch(() => undefined)

  const started = new Map<string, Promise<string>>()
  // Для какого запроса пользователя сессию уже возвращали в работу: второй раз за тот же запрос — не останавливаем.
  const returned = new Map<string, string | undefined>()
  let warning = ''

  const sessionText = async (): Promise<string> => {
    const [flow, sync] = await Promise.all([
      ask('flow-guard.js', { hook_event_name: 'SessionStart' }),
      ask('kit-sync.js', {}),
    ])
    return [flow?.hookSpecificOutput?.additionalContext, sync?.systemMessage].filter(Boolean).join('\n\n')
  }

  await ctx.session.hook('context', (async (event: { sessionID: string; system: System[] }) => {
    const text = started.get(event.sessionID) ?? sessionText()
    started.set(event.sessionID, text)
    const full = [await text, warning].filter(Boolean).join('\n\n')
    if (full) event.system.push({ type: 'text', text: full })
  }) as never)

  await ctx.tool.hook('execute.before', (async (event: { tool: string; input?: { command?: unknown; workdir?: unknown } }) => {
    const command = event.input?.command
    if (event.tool !== 'shell' || typeof command !== 'string' || !MAY_PUBLISH.test(command)) return
    const workdir = event.input?.workdir
    const answer = await ask('flow-guard.js', {
      hook_event_name: 'PreToolUse',
      tool_input: { command },
      ...(typeof workdir === 'string' ? { cwd: resolve(directory, workdir) } : {}),
    })
    const decision = answer?.hookSpecificOutput
    if (decision?.permissionDecision === 'deny') throw new Error(`flow-guard: ${decision.permissionDecisionReason}`)
  }) as never)

  try {
    await ctx.session.hook('experimental.idle', (async (event: { sessionID: string; background?: readonly unknown[] }) => {
      if (event.background?.length) return
      const { sessionID } = event
      // Субагенту задача не поручена: как и Stop в других агентах, проверка касается только основной сессии.
      const info = await ctx.session.get({ sessionID }).catch(() => undefined)
      if (info?.parentID) return
      const stored = await ctx.session.context({ sessionID }).catch((): readonly Stored[] => [])
      const prompt = stored.findLast(message => message.type === 'user')?.id
      const active = returned.has(sessionID) && returned.get(sessionID) === prompt
      const answer = await ask('flow-guard.js', { hook_event_name: 'Stop', stop_hook_active: active })
      if (answer?.decision !== 'block' || !answer.reason) return
      returned.set(sessionID, prompt)
      await ctx.session.synthetic({ sessionID, text: answer.reason })
    }) as never)
  } catch {
    warning = UNPROTECTED
  }
}
