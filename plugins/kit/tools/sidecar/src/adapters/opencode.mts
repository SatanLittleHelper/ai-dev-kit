// OpenCode backend-адаптер. `opencode run --format json` пишет NDJSON-ивенты;
// read-mode: без --auto право на запись НЕ блокируется (в неинтерактиве `run` не спрашивает), поэтому
// read-only держится на белом списке permissions в OPENCODE_CONFIG_CONTENT: всё запрещено, кроме read/glob/grep.
// Фоновый сервис opencode игнорирует env клиента, потому прогон идёт с --standalone (приватный сервер):
// иначе до него не дойдут ни permissions, ни метка AI_DEV_KIT_SIDECAR.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { SidecarError } from '../common.mts'
import type { AdapterRun, Backend, FinalizeResult, UsageCounts } from './index.mts'

const SES_RE = /^ses_[A-Za-z0-9]+$/
const parseJson = (s: string): any => { try { return JSON.parse(s) } catch { return null } }

// Порядок важен: последнее совпавшее правило побеждает. external_directory разрешён, чтобы ревьюер
// мог читать спеку/правила вне cwd; запись при этом запрещена целиком (edit, shell, subagent, skill, MCP).
export const READ_ONLY_PERMISSIONS = [
  { action: '*', resource: '*', effect: 'deny' },
  ...['read', 'glob', 'grep', 'external_directory'].map((action) => ({ action, resource: '*', effect: 'allow' })),
]

export const opencode: Backend = {
  id: 'opencode',
  bin: 'opencode',
  installHint: 'установи OpenCode (https://opencode.ai)',
  loginHint: 'opencode auth login',
  streamsOutput: true,

  runSpec(o: AdapterRun): string[] {
    // У `opencode run` нет флага effort: уровень рассуждений задаётся вариантом модели (`provider/model#variant`).
    // Явный `#вариант` в model главнее; пустой effort (по умолчанию для opencode) вариант не добавляет.
    const model = o.model && o.effort && !o.model.includes('#') ? `${o.model}#${o.effort}` : o.model
    return [
      'run', '--format', 'json',
      ...(o.session ? ['--session', o.session] : []),
      ...(model ? ['--model', model] : []),
      '--standalone',
      ...(o.mode === 'write' ? ['--auto'] : []),
      o.prompt,
    ]
  },

  env(o: AdapterRun): Record<string, string> {
    if (o.mode === 'write') return {}
    // Правила поверх уже заданного OPENCODE_CONFIG_CONTENT: наши идут последними и побеждают.
    const base = parseJson(process.env.OPENCODE_CONFIG_CONTENT ?? '') ?? {}
    const permissions = [...(Array.isArray(base.permissions) ? base.permissions : []), ...READ_ONLY_PERMISSIONS]
    return { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...base, permissions }) }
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
