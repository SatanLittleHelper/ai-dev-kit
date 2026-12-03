#!/usr/bin/env node
// sidecar — backend-agnostic runner for the kit's review/implement loops (codex | claude | opencode).
// Единая точка входа: маршрутизирует группы review/implement и закрывает error-конверт
// {"ok":false,"error":"…","hint":"…"} в stdout + «sidecar: …» в stderr + exitCode из SidecarError.
import { runReview } from '../src/review/cli.mts'
import { runImplement } from '../src/implement/cli.mts'
import { SidecarError, fail } from '../src/common.mts'

const [group, sub, ...rest] = process.argv.slice(2)
try {
  if (group === 'review') await runReview(sub, rest)
  else if (group === 'implement') await runImplement(sub, rest)
  else if (group === undefined) process.stdout.write(usageText() + '\n')
  else fail(`unknown group: ${group}\n\n${usageText()}`)
} catch (err) {
  const e = err as SidecarError
  process.stdout.write(JSON.stringify({ ok: false, error: e.message, ...(e.hint ? { hint: e.hint } : {}) }) + '\n')
  process.stderr.write(`sidecar: ${e.message}\n`)
  if (e.hint) process.stderr.write(`hint: ${e.hint}\n`)
  if (process.env.SIDECAR_DEBUG) process.stderr.write(`${e.stack}\n`)
  process.exit(e.exitCode ?? 1)
}
function usageText() { return `Usage:\n  sidecar review     status|next|record-iteration|finish|reset|wait|usage|session-usage <doc-path> […]\n  sidecar implement  status|start|resume|finish|reset <plan-path> […]\n\nSidecar agent (codex|claude|opencode) and its model come from .claude/dev-conventions.json (+ .claude/dev-conventions.local.json overrides):\n  --profile/--backend override sidecar.<role>.profile > sidecar.profile; unconfigured role prints {"needs_choice":true,…} and accepts --profile=X --save=project|local.\nWith no sidecar config at all the effective default is whatever the kit installed (sidecar.profile=codex) — no hidden fallback to the legacy "codex" block.\nState: .doc-review/<doc-slug>/ and .sidecar-implement/<plan-slug>/ in the CWD; git is never touched by this tool except read-only rev-parse.` }
