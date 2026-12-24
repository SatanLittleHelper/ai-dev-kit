import { issueKeysOf } from './status.mts'
import type { ForgeProvider, PullRequest } from './types.mts'

export async function buildTimeline(provider: ForgeProvider, key: string, marks: (number: number) => string[]) {
  const [user, recent] = await Promise.all([provider.currentUser(), provider.listRecentPulls()])
  const me = user.toLowerCase()
  const mine = (author: string): boolean => author.toLowerCase() === me
  const own = recent.filter(pull => !pull.fromFork && mine(pull.author) && issueKeysOf(pull).includes(key))

  const eventsOf = async (pull: PullRequest): Promise<string[]> => {
    const [commits, discussion] = await Promise.all([provider.listCommits(pull.number), provider.listThreads(pull.number)])
    const from = Date.parse(pull.createdAt as string)
    const to = Date.parse(pull.mergedAt as string)
    return [
      ...commits.filter(commit => !commit.author || mine(commit.author)).map(commit => commit.date),
      ...[...discussion.threads.flatMap(thread => thread.comments), ...discussion.general].filter(item => mine(item.author)).map(item => item.createdAt),
      ...marks(pull.number),
    ].filter(at => Date.parse(at) >= from && Date.parse(at) <= to).sort((a, b) => Date.parse(a) - Date.parse(b))
  }

  const merged = own.filter(pull => pull.merged && pull.createdAt && pull.mergedAt).sort((a, b) => a.number - b.number)
  return {
    key,
    pulls: await Promise.all(merged.map(async pull => ({ number: pull.number, createdAt: pull.createdAt, mergedAt: pull.mergedAt, events: await eventsOf(pull) }))),
    open: own.filter(pull => pull.state === 'open').map(pull => pull.number).sort((a, b) => a - b),
  }
}
