import { mkdirSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { Page } from 'playwright-core'
import { firstLine } from './errors.mts'
import type { IssueRequest, RestAttachment } from './issue-rest.mts'

// Только то, что агент может открыть и посмотреть; остальные вложения перечисляются без скачивания.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export interface Attachment {
  filename: string
  mimeType: string
  size: number
  path?: string
  error?: string
}

type DownloadRequest = IssueRequest & { cwd: string }

// Имя приходит из Jira: разделители пути заменяются, а id впереди разводит одноимённые файлы.
const fileName = (file: RestAttachment): string => `${file.id}-${file.filename}`.replace(/[/\\\u0000-\u001f]/g, '_')

async function saveImage(page: Page, file: RestAttachment, { baseUrl, key, cwd, timeoutMs }: DownloadRequest): Promise<Pick<Attachment, 'path' | 'error'>> {
  try {
    // Запрос идёт с куками сессии, поэтому только на саму Jira.
    if (new URL(file.content).origin !== new URL(baseUrl).origin) return { error: 'чужой адрес вложения' }
    const response = await page.request.get(file.content, { timeout: timeoutMs })
    if (!response.ok()) return { error: `HTTP ${response.status()}` }
    const folder = posix.join('tmp', 'jira', key)
    const path = posix.join(folder, fileName(file))
    mkdirSync(join(cwd, folder), { recursive: true })
    writeFileSync(join(cwd, path), await response.body())
    return { path }
  } catch (error) {
    return { error: firstLine(error) }
  }
}

export function downloadAttachments(page: Page, files: RestAttachment[], request: DownloadRequest): Promise<Attachment[]> {
  return Promise.all(files.map(async file => ({
    filename: file.filename,
    mimeType: file.mimeType,
    size: file.size,
    ...(IMAGE_TYPES.has(file.mimeType) ? await saveImage(page, file, request) : {}),
  })))
}
