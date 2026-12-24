import { CliError, EXIT } from '../errors.mts'
import type { WorkCalendar } from './time.mts'

interface Raw { jira?: { enabled?: unknown; worklog?: { enabled?: unknown; workHours?: unknown; nonWorkingDays?: unknown } } }

const HOURS = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-4]):([0-5]\d)$/

export function loadWorklogConfig(merged: Record<string, unknown> | null): { enabled: boolean; calendar: WorkCalendar } {
  const jira = (merged as Raw | null)?.jira
  const raw = jira?.worklog
  const invalid = () => new CliError('jira.worklog.workHours должен быть вида 10:00-19:00.', EXIT.FAILURE, 'config')
  const match = HOURS.exec(typeof raw?.workHours === 'string' ? raw.workHours : '10:00-19:00')
  if (!match) throw invalid()
  const from = Number(match[1]) * 60 + Number(match[2])
  const to = Number(match[3]) * 60 + Number(match[4])
  if (to <= from) throw invalid()
  const days = Array.isArray(raw?.nonWorkingDays) ? raw.nonWorkingDays.filter((day): day is string => typeof day === 'string') : []
  return { enabled: jira?.enabled !== false && raw?.enabled === true, calendar: { from, to, nonWorkingDays: new Set(days) } }
}
