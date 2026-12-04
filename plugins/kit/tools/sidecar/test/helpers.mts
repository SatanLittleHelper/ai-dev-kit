import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const tmp = (prefix = 'sidecar') => mkdtempSync(join(tmpdir(), `${prefix}-`))
