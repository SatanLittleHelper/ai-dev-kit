#!/usr/bin/env node
import { dispatch } from './run.mts'

const r = dispatch(process.argv.slice(2), process.cwd())
process.stdout.write(r.stdout)
process.stderr.write(r.stderr)
process.exitCode = r.code
