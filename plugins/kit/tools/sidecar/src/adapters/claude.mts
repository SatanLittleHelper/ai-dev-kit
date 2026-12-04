// Claude Code backend-адаптер. read/write режимы энфорсятся permission-движком CLI
// (OS-level sandbox как у codex нет — честная оговорка в спеке).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { SidecarError } from '../common.mts'
import type { AdapterRun, Backend, FinalizeResult, UsageCounts } from './index.mts'

const WRITE_DENY = ['Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)', 'Bash(git restore:*)', 'Bash(git rebase:*)', 'Bash(git clean:*)', 'Bash(git merge:*)', 'Bash(git stash:*)']

const parseJson = (s: string): any => { try { return JSON.parse(s) } catch { return null } }

function readResult(o: AdapterRun): any {
  if (!existsSync(o.paths.stdout)) return null
  return parseJson(readFileSync(o.paths.stdout, 'utf8'))
}

export const claude: Backend = {
  id: 'claude',
  bin: 'claude',
  installHint: 'установи Claude Code CLI',
  loginHint: 'запусти `claude` и залогинься',

  runSpec(o: AdapterRun): string[] {
    const settings = o.mode === 'write'
      ? { permissions: { defaultMode: 'acceptEdits', allow: ['Bash'], deny: WRITE_DENY } }
      : { permissions: { defaultMode: 'default', allow: ['Read', 'Grep', 'Glob'], deny: ['Edit', 'Write', 'NotebookEdit', 'Bash', 'WebFetch', 'WebSearch'] } }
    writeFileSync(o.paths.settings, JSON.stringify(settings, null, 2))
    return [
      '-p', '--output-format', 'json', '--settings', o.paths.settings,
      ...(o.model ? ['--model', o.model] : []),
      ...(o.session ? ['--resume', o.session] : []),
      o.prompt,
    ]
  },

  session(line: string): string | null {
    const obj = parseJson(line)
    return obj?.type === 'result' ? (obj.session_id ?? null) : null
  },

  usage(line: string): UsageCounts | null {
    const obj = parseJson(line)
    const usage = obj?.type === 'result' ? obj.usage : undefined
    if (!usage || !Number.isFinite(usage.input_tokens) || !Number.isFinite(usage.output_tokens)) return null
    const cached = usage.cache_read_input_tokens ?? 0
    return { calls: 1, input: usage.input_tokens + cached, cachedInput: cached, output: usage.output_tokens }
  },

  finalize(o: AdapterRun, capturedSession: string | null): FinalizeResult {
    const obj = readResult(o)
    if (!obj) throw new SidecarError(`claude не вернул валидный JSON в ${o.paths.stdout}`)
    // non-zero exit может нести валидный JSON с is_error/api_error_status — classify его отдельно от transport failure.
    if (obj.is_error) {
      const reason = obj.terminal_reason ? ` (terminal_reason ${obj.terminal_reason})` : ''
      const status = obj.api_error_status ? ` (api_error_status ${obj.api_error_status})` : ''
      const err = new SidecarError(`claude sidecar failed: ${String(obj.result ?? obj.subtype ?? '').slice(0, 400)}${status}${reason}`)
      // Кинутая ошибка несёт session_id (из JSON, иначе аргумент capturedSession) — чтобы упавший прогон оставался возобновляемым (как в исходных скриптах).
      err.capturedSessionId = obj.session_id ?? capturedSession
      throw err
    }
    const text = typeof obj.result === 'string' ? obj.result : ''
    const session = obj.session_id ?? capturedSession ?? null
    writeFileSync(o.paths.report, text)
    return { text, session }
  },

  transient(text: string): boolean {
    return /overloaded|529/i.test(text)
  },

  authHint(text: string): string | null {
    if (/usage_limit|rate limit|weekly limit/i.test(text)) return 'Claude usage limit — дождись сброса или смени модель (sidecar.profiles)'
    if (/401|invalid api key|unauthorized/i.test(text)) return 'открыть `claude` и пройти логин'
    return null
  },
}
