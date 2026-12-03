// Codex backend-адаптер: argv/парсеры перенесены дословно из
// skills/doc-review/scripts/{profiles.mjs,doc-review.mjs} и skills/codex-implement/scripts/codex-implement.mjs.
// Сообщения об ошибках — контракт для пользователей, не менять формулировки.
import { existsSync, readFileSync } from 'node:fs'
import { SidecarError } from '../common.mts'
import type { AdapterRun, Backend, FinalizeResult, UsageCounts } from './index.mts'

// `-c key=value` values are parsed as TOML, so a map must be an inline table {"k"="v"}, not JSON {"k":"v"}.
const tomlInlineTable = (obj: Record<string, string>) =>
  `{${Object.entries(obj).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(String(v))}`).join(',')}}`
const isStringMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v as Record<string, unknown>).every(([k, x]) => !!k && typeof x === 'string' && !!x)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRANSIENT_STREAM_RE = /OutputTextDelta without active item|stream (?:disconnected|closed|ended) before|error decoding response body/i

function extractSessionId(line: string): string | null {
  let evt: any
  try { evt = JSON.parse(line) } catch { return null }
  // `codex exec --json` emits {"type":"thread.started","thread_id":"<uuid>"} as its first event.
  // Older / alternate shapes (session_configured, session_meta) use different keys — probe them all.
  const candidates = [
    evt?.thread_id,
    evt?.session_id,
    evt?.id,
    evt?.payload?.thread_id,
    evt?.payload?.session_id,
    evt?.payload?.id,
    evt?.msg?.thread_id,
    evt?.msg?.session_id,
    evt?.msg?.id,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && UUID_RE.test(c)) return c
  }
  return null
}

export const codex: Backend = {
  id: 'codex',
  bin: 'codex',
  installHint: 'npm install -g @openai/codex',
  loginHint: 'codex login',

  runSpec(o: AdapterRun): string[] {
    // Model/provider selection is passed via -m/-c, which both `exec` and `exec resume` accept.
    const modelArgs: string[] = []
    for (const ov of (o.extra.overrides as string[] | undefined) ?? []) modelArgs.push('-c', ov)
    if (o.model) modelArgs.push('-m', o.model)
    modelArgs.push('-c', `model_reasoning_effort=${o.effort}`)

    const argv = ['exec']
    if (o.session) {
      // `codex exec resume` re-attaches to the stored session's workspace and sandbox
      // mode implicitly — it does not accept -C or -s on this subcommand.
      argv.push('resume', o.session)
      argv.push('--json', '--output-last-message', o.paths.report, ...modelArgs, o.prompt)
    } else {
      argv.push('-C', o.cwd)
      argv.push('-s', o.mode === 'write' ? 'workspace-write' : 'read-only')
      argv.push('--json', '--output-last-message', o.paths.report, ...modelArgs, o.prompt)
    }
    return argv
  },

  session(line: string): string | null {
    return extractSessionId(line)
  },

  usage(line: string): UsageCounts | null {
    let evt: any
    try { evt = JSON.parse(line) } catch { return null }
    const usage = evt?.type === 'turn.completed' ? evt.usage : undefined
    if (usage && Number.isFinite(usage.input_tokens) && Number.isFinite(usage.output_tokens)) {
      return { calls: 1, input: usage.input_tokens, cachedInput: usage.cached_input_tokens ?? 0, output: usage.output_tokens }
    }
    return null
  },

  finalize(o: AdapterRun, capturedSession: string | null): FinalizeResult {
    if (!existsSync(o.paths.report)) {
      throw new SidecarError(`codex did not write report to ${o.paths.report}`, { exitCode: 1 })
    }
    return { text: readFileSync(o.paths.report, 'utf8'), session: capturedSession }
  },

  transient(text: string): boolean {
    return TRANSIENT_STREAM_RE.test(text)
  },

  authHint(text: string): string | null {
    return /login|unauthorized|401|api key/i.test(text) ? 'run `codex login`' : null
  },

  prepare(fields: Record<string, unknown>, profileName: string): Record<string, unknown> {
    const name = profileName
    // Everything Codex needs beyond -m, as `-c key=value` overrides (valid for `exec` and `exec resume`).
    const overrides: string[] = []
    const prov = (fields.provider as Record<string, unknown> | undefined) ?? null
    let modelProvider = (fields.modelProvider as string | null | undefined) ?? null
    if (prov) {
      if (!prov.baseUrl) throw new SidecarError(`profile "${name}": provider.baseUrl is required`)
      const id = String(prov.id ?? `aidk-${name}`)
      if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new SidecarError(`profile "${name}": provider.id must match [A-Za-z0-9_-]+`)
      const envKey = prov.envKey as string | undefined
      if (envKey && !process.env[envKey]) {
        throw new SidecarError(`profile "${name}": env var ${envKey} (provider.envKey) is not set — export it before running; the key is never stored in config`)
      }
      const q = (k: string, v: unknown) => overrides.push(`model_providers.${id}.${k}=${JSON.stringify(String(v))}`)
      q('name', prov.name ?? id)
      q('base_url', prov.baseUrl)
      if (envKey) q('env_key', envKey)
      q('wire_api', prov.wireApi ?? 'responses')
      if (prov.queryParams && typeof prov.queryParams === 'object') {
        overrides.push(`model_providers.${id}.query_params=${tomlInlineTable(prov.queryParams as Record<string, string>)}`)
      }
      if (prov.headers != null) {
        if (!isStringMap(prov.headers)) throw new SidecarError(`profile "${name}": provider.headers must be an object of string values`)
        overrides.push(`model_providers.${id}.http_headers=${tomlInlineTable(prov.headers)}`)
      }
      if (prov.envHeaders != null) {
        if (!isStringMap(prov.envHeaders)) throw new SidecarError(`profile "${name}": provider.envHeaders must be an object { "Header": "ENV_VAR_NAME" }`)
        for (const [header, envVar] of Object.entries(prov.envHeaders)) {
          if (!process.env[envVar]) throw new SidecarError(`profile "${name}": env var ${envVar} (provider.envHeaders.${header}) is not set — export it before running`)
        }
        overrides.push(`model_providers.${id}.env_http_headers=${tomlInlineTable(prov.envHeaders)}`)
      }
      modelProvider = id
    }
    for (const [key, flag] of [['contextWindow', 'model_context_window'], ['autoCompactTokenLimit', 'model_auto_compact_token_limit']] as const) {
      const v = fields[key]
      if (v == null) continue
      if (!Number.isInteger(v) || (v as number) <= 0) throw new SidecarError(`profile "${name}": ${key} must be a positive integer (tokens)`)
      overrides.push(`${flag}=${v}`)
    }
    if (fields.codexProfile) overrides.push(`profile=${JSON.stringify(fields.codexProfile)}`)
    if (modelProvider) overrides.push(`model_provider=${JSON.stringify(modelProvider)}`)

    return { ...fields, overrides, modelProvider, codexProfile: fields.codexProfile ?? null }
  },
}
