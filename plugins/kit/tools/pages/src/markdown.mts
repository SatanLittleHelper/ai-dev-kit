import { convertConfluence } from './confluence.mts'
import type { Losses } from './core.mts'
import { convertHtml } from './html.mts'

export type { Losses }

export interface Converted {
  markdown: string
  losses: Losses
}

export const convert = (source: string, mode: 'html' | 'confluence'): Converted =>
  mode === 'confluence' ? convertConfluence(source) : convertHtml(source)
