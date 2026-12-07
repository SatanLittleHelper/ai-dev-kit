import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { checkBody } from './check.ts'
import type { Ports } from './check.ts'

export const nodePorts = (cwd: string): Ports => ({
  git: args => new Promise(done => {
    // Большой дифф миграции не должен выпадать из проверки на DROP из-за лимита в 1 МиБ.
    execFile('git', [...args], { cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => done(error ? undefined : stdout.trim()))
  }),
  readFile: path => readFile(resolve(cwd, path), 'utf8').catch(() => undefined),
})

type Draft = { body: string; base?: string }

// CliError передаёт обёртка: путь к Forgejo CLI в ките и в копиях плагинов разный.
export const guardDraft = (CliError: new (message: string, code: number) => Error) => async ({ body, base }: Draft): Promise<void> => {
  const { problem, warning } = await checkBody(nodePorts(process.cwd()), body, base)
  if (problem) throw new CliError(problem, 2)
  if (warning) process.stderr.write(`${warning}\n`)
}
