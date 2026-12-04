// OpenCode backend-адаптер. `opencode run --format json` пишет NDJSON-ивенты;
// read-mode = без --auto (в неинтерактиве права на запись не подтвердить ⇒ фактически read-only).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { SidecarError } from '../common.mts'
import type { AdapterRun, Backend, FinalizeResult, UsageCounts } from './index.mts'

const SES_RE = /^ses_[A-Za-z0-9]+$/
const parseJson = (s: string): any => { try { return JSON.parse(s) } catch { return null } }

export const opencode: Backend = {
  id: 'opencode',
  bin: 'opencode',
  installHint: 'установи OpenCode (https://opencode.ai)',
  loginHint: 'opencode auth login',

  runSpec(o: AdapterRun): string[] {
    return [
      'run', '--format', 'json',
      ...(o.session ? ['--session', o.session] : []),
      ...(o.model ? ['--model', o.model] : []),
      ...(o.mode === 'write' ? ['--auto'] : []),
      o.prompt,
    ]
  },

  session(line: string): string | null {
    const obj = parseJson(line)
    const id = obj?.sessionID
    return typeof id === 'string' && SES_RE.test(id) ? id : null
  },

  usage(line: string): UsageCounts | null {
    const obj = parseJson(line)
    if (obj?.type !== 'step_finish') return null
    const t = obj.part?.tokens
    if (!t || !Number.isFinite(t.input) || !Number.isFinite(t.output)) return null
    const cached = t.cache?.read ?? 0
    return { calls: 1, input: t.input + cached, cachedInput: cached, output: t.output }
  },

  finalize(o: AdapterRun, capturedSession: string | null): FinalizeResult {
    let text: string | null = null
    let session: string | null = capturedSession
    if (existsSync(o.paths.stdout)) {
      for (const line of readFileSync(o.paths.stdout, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue
        const evt = parseJson(line)
        if (!evt) continue
        if (!session) {
          const id = evt.sessionID
          if (typeof id === 'string' && SES_RE.test(id)) session = id
        }
        if (evt.type === 'error') throw new SidecarError(`opencode run не вернул текст ответа: ${String(evt.text ?? evt.error ?? JSON.stringify(evt)).slice(0, 400)}`)
        if (evt.type === 'text' && typeof evt.part?.text === 'string' && evt.part.text) text = evt.part.text
      }
    }
    if (text == null) throw new SidecarError('opencode run не вернул текст ответа')
    writeFileSync(o.paths.report, text)
    return { text, session }
  },

  authHint(text: string): string | null {
    return /auth|unauthorized|not logged in|invalid/i.test(text) ? 'opencode auth login' : null
  },
}
