import { readFileSync } from 'node:fs'

export const loadRegistry = () => JSON.parse(readFileSync(new URL('../registry/components.json', import.meta.url), 'utf8')).components
