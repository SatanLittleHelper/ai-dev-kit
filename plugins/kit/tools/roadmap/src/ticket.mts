import { updateStepFields } from './json-edit.mts'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { acquireClaim } from '../../shared/process-lock.mts'
import { locateStep } from './locate.mts'
import { parseRoadmap } from './parse.mts'
import { writeFileAtomic, writeIfUnchanged } from './state.mts'
import { blocked, errorMessage, ok } from './types.mts'
import type { CommandResponse, RoadmapState } from './types.mts'

interface Journal {
  slug: string
  id: string
  key: string
  oldMarkdown: string
  nextMarkdown: string
  oldState: string
  nextState: string
}

export function setStepTicket(
  root: string, id: string, options: { roadmap?: string; key: string },
  hooks?: { beforeWrite?(path: string): void },
): CommandResponse<{ id: string; key: string }> {
  const { roadmap: slug, key } = options
  if (!slug || !/^[\w-]+$/.test(slug)) return blocked('Укажите --roadmap <слаг>.')
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return blocked('Укажите Jira-ключ вида ACD-123.')
  const journal = join(root, 'tmp', 'roadmap-ticket-journal', slug + '.json')
  let release
  try {
    release = acquireClaim(journal + '.lock', () => new Error('Выполняется запись в этот роадмап.'))
    const located = locateStep(root,id,slug)
    if ('result' in located) return located
    const { markdown, stateText, ref } = located
    let j: Journal
    if (existsSync(journal)) {
      j = JSON.parse(readFileSync(journal,'utf8'))
      if (j.slug !== slug || j.id !== id || j.key !== key) return blocked(`Сначала завершите запись ${j.id} / ${j.key} в роадмап ${slug}.`)
      if (![j.oldMarkdown,j.nextMarkdown].includes(markdown) || ![j.oldState,j.nextState].includes(stateText)) {
        return blocked('После незавершённой записи файлы изменились. Сверьте Markdown и roadmap-state.json.')
      }
    } else {
      const parsed = parseRoadmap(markdown).steps.filter(s => s.id === id)
      const allParsed = parseRoadmap(markdown).steps
      const state: RoadmapState = JSON.parse(stateText)
      const matches = state.steps.filter(s => s.id === id)
      if (parsed.length !== 1 || matches.length !== 1 || matches[0].ticket !== parsed[0].ticket) return blocked(`Данные шага ${id} в Markdown и состоянии расходятся.`)
      if (allParsed.some(s => s.id !== id && s.ticket === key) || state.steps.some(s => s.id !== id && s.ticket === key)) return blocked(`Ключ ${key} уже назначен другому шагу роадмапа.`)
      if (matches[0].ticket === key) return ok({ id,key })
      if (matches[0].ticket !== 'TBD') return blocked(`Шаг ${id} уже связан с ${matches[0].ticket}.`)
      const lines = markdown.split('\n')
      const index = parsed[0].line - 1
      lines[index] = lines[index].replace(/\(Jira:\s*TBD\s*\)/, `(Jira: ${key})`)
      matches[0].ticket = key
      j = { id, key, slug, oldMarkdown: markdown, oldState: stateText, nextMarkdown: lines.join('\n'), nextState: updateStepFields(stateText, id, { ticket: key }) }
      writeFileAtomic(journal,JSON.stringify(j))
    }
    if (markdown !== j.nextMarkdown) {
      try {
        hooks?.beforeWrite?.(ref.roadmapFile)
        writeIfUnchanged(ref.roadmapFile, j.oldMarkdown, j.nextMarkdown)
      } catch (error) {
        if (stateText === j.oldState) rmSync(journal)
        throw error
      }
    }
    if (stateText !== j.nextState) {
      try {
        hooks?.beforeWrite?.(ref.stateFile)
        writeIfUnchanged(ref.stateFile, j.oldState, j.nextState)
      } catch (error) {
        writeIfUnchanged(ref.roadmapFile, j.nextMarkdown, j.oldMarkdown)
        rmSync(journal)
        throw error
      }
    }
    rmSync(journal)
    return ok({ id,key })
  } catch (error) { return blocked(errorMessage(error)) }
  finally { release?.() }
}
