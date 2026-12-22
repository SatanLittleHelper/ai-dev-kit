import { CliError } from './errors.mts'

export interface Link { fileKey: string; nodeId?: string }

export const nodeUrl = (fileKey: string, nodeId: string): string =>
  `https://www.figma.com/design/${fileKey}/file?node-id=${encodeURIComponent(nodeId.replaceAll(':', '-'))}`

export function parseLink(raw: string): Link {
  const url = URL.canParse(raw) ? new URL(raw) : null
  const fileKey = url?.pathname.match(/^\/(?:design|file)\/([A-Za-z0-9]+)/)?.[1]
  if (!url || url.protocol !== 'https:' || !['figma.com', 'www.figma.com'].includes(url.hostname) || !fileKey) {
    throw new CliError('Нужна ссылка вида https://www.figma.com/design/<файл>/…', 'usage', 2)
  }
  const nodeId = url.searchParams.get('node-id')?.replaceAll('-', ':')
  return { fileKey, ...(nodeId && { nodeId }) }
}
