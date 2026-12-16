// `sidecar preflight [--profile <имя>] [--role review|implement] [--text]`: та же проба, что перед кругом,
// но кэш игнорируется. Профиль и модель выбираются теми же правилами, что для роли круга.
import { fail, parseArgs } from './common.mts'
import { ensureReachable } from './preflight.mts'
import { resolveOrAsk, resolveProfile, type ResolvedProfile, type Role } from './profiles.mts'

const print = (line: string): void => { process.stdout.write(`${line}\n`) }

export async function runPreflight(args: string[]): Promise<void> {
  const { flags } = parseArgs(args)
  const text = flags.text === true || flags.text === 'true'
  const role = flags.role ?? 'review'
  if (role !== 'review' && role !== 'implement') fail(`--role must be review|implement; got ${role}`)
  const cwd = process.cwd()

  let profile: ResolvedProfile
  if (text) {
    const resolution = resolveProfile({ cwd, role: role as Role, flags })
    if (resolution.needsChoice) {
      print(`профиль не выбран (кандидаты: ${resolution.candidates.map((candidate) => candidate.profile).join(', ') || 'нет'}); повторите с --profile=<имя>`)
      return
    }
    profile = resolution.profile
  } else {
    const resolved = resolveOrAsk({ cwd, role: role as Role, flags })
    if (!resolved) return
    profile = resolved.profile
  }

  const result = await ensureReachable({ cwd, subject: profile, pinned: false, ignoreCache: true })
  if (result.skipped) {
    print(text ? 'проба не нужна: агент профиля не opencode' : JSON.stringify({ ok: true, skipped: true, reason: result.reason }))
    return
  }
  print(text
    ? `opencode: профиль ${profile.profile}, модель ${profile.model ?? 'из конфигурации opencode'} отвечает (${result.elapsedMs} мс)`
    : JSON.stringify({ ok: true, profile: profile.profile, agent: profile.agent, model: profile.model, elapsedMs: result.elapsedMs }))
}
