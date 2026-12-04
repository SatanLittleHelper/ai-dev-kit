// Резолвер sidecar-профилей: config → агент/модель/effort/timeout.
// Цепочка приоритета имён: --profile > sidecar.<role>.profile > sidecar.profile.
// Если имя не выбрано — needs_choice со списком кандидатов (встроенные агенты + настроенные профили).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadDevConventions, LOCAL_CONFIG_FILE, PROJECT_CONFIG_FILE, section } from './config.mts'
import { fail } from './common.mts'
import { BACKEND_IDS, backendAvailable, getBackend, type BackendId } from './adapters/index.mts'

export type Role = 'review' | 'implement'
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const PLACEHOLDER_RE = /YOUR-/

const BUILTIN: Record<BackendId, Record<string, unknown>> = { codex: { agent: 'codex' }, claude: { agent: 'claude' }, opencode: { agent: 'opencode' } }
const ROLE_DEFAULTS: Record<Role, { model: string | null; effort: string }> = {
  review: { model: 'gpt-5.6-luna', effort: 'medium' },
  implement: { model: 'gpt-6.1-sol', effort: 'medium' },
}

export interface Candidate { profile: string; agent: BackendId; model: string | null; note: string }
export interface ResolvedProfile { profile: string; agent: BackendId; model: string | null; effort: string; timeoutMin: number | null; maxCheckpoints: number | null; extra: Record<string, unknown> }
export type Resolution = ({ needsChoice: true; candidates: Candidate[]; hint?: string } | { needsChoice: false; profile: ResolvedProfile })

const hasPlaceholder = (fields: Record<string, unknown>) =>
  PLACEHOLDER_RE.test(String(fields.model ?? '')) || PLACEHOLDER_RE.test(String((fields.provider as any)?.baseUrl ?? ''))

export function listCandidates(cwd: string, profiles: Record<string, unknown>): Candidate[] {
  const out: Candidate[] = []
  for (const id of BACKEND_IDS) if (backendAvailable(id)) out.push({ profile: id, agent: id, model: null, note: `built-in ${id}` })
  for (const [name, raw] of Object.entries(profiles)) {
    if (!isObj(raw) || hasPlaceholder(raw)) continue
    const agent = (str(raw.agent) ?? (name === 'codex' ? 'codex' : null)) as BackendId | null
    if (!agent || !BACKEND_IDS.includes(agent) || !backendAvailable(agent)) continue
    const existing = out.find((c) => c.profile === name)
    if (existing) { existing.model = str(raw.model); existing.note = `configured profile ${name}` }
    else out.push({ profile: name, agent, model: str(raw.model), note: `configured profile ${name}` })
  }
  return out
}

export function resolveProfile({ cwd, role, flags }: { cwd: string; role: Role; flags: Record<string, string | boolean> }): Resolution {
  const conv = loadDevConventions(cwd)
  const side = section(conv, 'sidecar')
  const profiles = isObj(side.profiles) ? side.profiles : {}
  const roleCfg = isObj(side[role]) ? (side[role] as Record<string, unknown>) : {}
  const name = str(flags.profile) ?? str(roleCfg.profile) ?? str(side.profile) ?? null
  const backendFlag = str(flags.backend) ?? str(roleCfg.agent) ?? null
  if (name === null && backendFlag === null) {
    const legacy = isObj(conv.config.codex) ? (conv.config.codex as Record<string, unknown>) : {}
    const hint = Object.keys(legacy).length
      ? 'найден legacy-блок "codex": перенесите codex.profile → sidecar.profile, codex.profiles.* → sidecar.profiles.* (добавив agent:"codex"), codex.review/implement → sidecar.review/implement'
      : undefined
    return { needsChoice: true, candidates: listCandidates(cwd, profiles), ...(hint ? { hint } : {}) }
  }
  const effectiveName = name ?? (BACKEND_IDS.includes(backendFlag as BackendId) ? backendFlag : null) ?? ''
  const builtin = (BUILTIN as Record<string, Record<string, unknown> | undefined>)[effectiveName] ?? null
  const custom = isObj(profiles[effectiveName]) ? (profiles[effectiveName] as Record<string, unknown>) : null
  if (!builtin && !custom) fail(`unknown profile "${effectiveName}" (known: ${[...new Set([...BACKEND_IDS, ...Object.keys(profiles)])].join(', ')})`)
  const merged = { ...(builtin ?? {}), ...(custom ?? {}) }
  const agent = ((backendFlag && backendFlag !== effectiveName ? backendFlag : null) ?? str(merged.agent) ?? effectiveName) as BackendId
  if (!BACKEND_IDS.includes(agent)) fail(`profile "${effectiveName}": unknown agent "${agent}" (known: ${BACKEND_IDS.join(', ')})`)
  if (!backendAvailable(agent)) fail(`sidecar agent «${agent}» недоступен`, { hint: getBackend(agent).installHint })

  const roleApplies = effectiveName === (str(roleCfg.profile) ?? str(side.profile) ?? str(roleCfg.agent) ?? null)
  const pick = (key: string): unknown => {
    const f = flags[key]; if (typeof f === 'string' || typeof f === 'number') return f
    if (roleApplies && roleCfg[key] !== undefined) return roleCfg[key]
    return merged[key] ?? null
  }
  if (hasPlaceholder(merged)) fail(`profile "${effectiveName}" is not configured yet: replace the YOUR-… placeholders (model, provider.baseUrl) in sidecar.profiles.${effectiveName} in ${PROJECT_CONFIG_FILE} / ${LOCAL_CONFIG_FILE}`)
  const modelPicked = str(pick('model'))
  //Today's semantics: the built-in `codex` profile always has its role's model; a custom codex profile needs an explicit model or codexProfile.
  if (agent === 'codex' && effectiveName !== 'codex' && !modelPicked && !merged.codexProfile) fail(`profile "${effectiveName}" needs a model: set sidecar.profiles.${effectiveName}.model (or sidecar.${role}.model), pass --model, or use a codexProfile that defines it`)
  const model = modelPicked ?? (agent === 'codex' ? ROLE_DEFAULTS[role].model : null)
  for (const codexOnly of ['provider', 'modelProvider', 'codexProfile', 'contextWindow', 'autoCompactTokenLimit'])
    if (agent !== 'codex' && merged[codexOnly] !== undefined) fail(`profile "${effectiveName}": поле ${codexOnly} поддержано только backend=codex`)
  const extra = getBackend(agent).prepare ? getBackend(agent).prepare!(merged, effectiveName) : {}
  const timeoutRaw = pick('timeoutMin'); const maxRaw = pick('maxCheckpoints')
  return { needsChoice: false, profile: {
    profile: effectiveName, agent, model,
    effort: String(pick('effort') ?? ROLE_DEFAULTS[role].effort),
    timeoutMin: timeoutRaw === null ? null : Number(timeoutRaw),
    maxCheckpoints: maxRaw === null ? null : Number(maxRaw),
    extra: isObj(extra) ? extra : {},
  } }
}

export function saveChoice({ cwd, scope, role, name }: { cwd: string; scope: 'project' | 'local'; role: Role; name: string }): string {
  const file = join(cwd, scope === 'local' ? LOCAL_CONFIG_FILE : PROJECT_CONFIG_FILE)
  let config: Record<string, unknown> = {}
  if (existsSync(file)) {
    try { config = JSON.parse(readFileSync(file, 'utf8')) } catch (err) { fail(`${file} is malformed: ${(err as Error).message}`) }
    if (!isObj(config)) fail(`${file} must contain a JSON object`)
  }
  const side = isObj(config.sidecar) ? config.sidecar : (config.sidecar = {})
  const roleSec = isObj(side[role]) ? (side[role] as Record<string, unknown>) : (side[role] = {})
  roleSec.profile = name
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
  return file
}

// Общий контракт review/implement-петель: неразрешённый профиль — не ошибка, а needs_choice в
// stdout (exit 0, state к этому моменту не создан); хост отвечает `--profile=… --save=…`.
// Возвращает разрешённый профиль либо null, когда напечатан needs_choice.
export function resolveOrAsk({ cwd, role, flags }: {
  cwd: string; role: Role; flags: Record<string, string | boolean>
}): Extract<Resolution, { needsChoice: false }> | null {
  const resolved = resolveProfile({ cwd, role, flags })
  if (resolved.needsChoice) {
    process.stdout.write(JSON.stringify({ needs_choice: true, candidates: resolved.candidates, ...(resolved.hint ? { hint: resolved.hint } : {}) }) + '\n')
    return null
  }
  return resolved
}

// `--save=<scope>` — валидация значения и запись выбора (только на свежем запуске); undefined,
// когда флаг не передан.
export function saveChoiceFlag({ cwd, role, flags, name }: {
  cwd: string; role: Role; flags: Record<string, string | boolean>; name: string
}): string | undefined {
  if (flags.save === undefined) return undefined
  if (flags.save !== 'project' && flags.save !== 'local') fail(`--save must be project|local; got ${flags.save}`)
  return saveChoice({ cwd, scope: flags.save, role, name })
}
