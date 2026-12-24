import { deepMerge, isObject } from '../../shared/merge-config.mts'
import { LOCAL_FILE, PROJECT_FILE, UpdateBlocked, readObject, writeProject } from './update-config.mts'

export type JiraAnswer = 'no' | 'yes' | 'worklog'
export type JiraNeed = keyof typeof NEEDS
export type JiraReply = { answer: string; url?: string; prefix?: string }
export type JiraQuestion = { question: string; answers: { id: JiraAnswer; label: string }[]; needs: JiraNeed[]; command: string }

const NEEDS = { url: '--url <адрес Jira>', prefix: '--prefix <префикс тикетов>' }
const LABELS: Record<JiraAnswer, string> = { no: 'Нет', worklog: 'Да, со списанием времени', yes: 'Да, без списания времени' }

const merged = (root: string) => deepMerge(readObject(root, PROJECT_FILE), readObject(root, LOCAL_FILE))

// null — решение уже принято, спрашивать нечего.
export function jiraQuestion(root: string): JiraQuestion | null {
  const config = merged(root)
  const jira = isObject(config.jira) ? config.jira : {}
  if (jira.enabled === false) return null
  const configured = Boolean(jira.baseUrl)
  if (configured && isObject(jira.worklog) && typeof jira.worklog.enabled === 'boolean') return null
  const ids: JiraAnswer[] = configured ? ['worklog', 'yes'] : ['no', 'worklog', 'yes']
  return {
    question: configured ? 'Списывать время по задачам в Jira после merge?' : 'Нужна ли Jira в этом проекте?',
    answers: ids.map(id => ({ id, label: LABELS[id] })),
    needs: [...(configured ? [] : ['url' as const]), ...(configured || config.ticketPrefix ? [] : ['prefix' as const])],
    command: `kit jira <${ids.join('|')}>`,
  }
}

export function saveJira(root: string, { answer, url, prefix }: JiraReply): void {
  if (!Object.hasOwn(LABELS, answer)) throw new UpdateBlocked(`ответ о Jira: ${Object.keys(LABELS).join(', ')}`)
  const config = readObject(root, PROJECT_FILE)
  const jira: Record<string, unknown> = isObject(config.jira) ? { ...config.jira } : {}
  if (answer === 'no') jira.enabled = false
  else {
    const effective = merged(root)
    const known = isObject(effective.jira) ? effective.jira.baseUrl : undefined
    if (url !== undefined && !['http:', 'https:'].includes(URL.parse(url)?.protocol ?? '')) throw new UpdateBlocked('--url должен быть адресом http(s)')
    if (!url && !known) throw new UpdateBlocked('нужен --url <адрес Jira>')
    if (!prefix && !known && !effective.ticketPrefix) throw new UpdateBlocked('нужен --prefix <префикс тикетов>')
    delete jira.enabled
    if (url) jira.baseUrl = url
    if (prefix) config.ticketPrefix = prefix
    jira.worklog = { ...(isObject(jira.worklog) ? jira.worklog : {}), enabled: answer === 'worklog' }
  }
  config.jira = jira
  writeProject(root, config)
}

export const renderJiraOptions = ({ question, answers }: JiraQuestion): string[] => [question, ...answers.map(answer => `  ${answer.id} — ${answer.label}`)]

export const renderJiraQuestion = (jira: JiraQuestion): string[] => [...renderJiraOptions(jira), `ответ: ${[jira.command, ...jira.needs.map(need => NEEDS[need])].join(' ')}`]
