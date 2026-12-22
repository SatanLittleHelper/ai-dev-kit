export class CliError extends Error {
  kind: string
  exit: number
  extra: Record<string, unknown>
  constructor(message: string, kind: string, exit = 1, extra: Record<string, unknown> = {}) {
    super(message)
    this.name = 'CliError'
    this.kind = kind
    this.exit = exit
    this.extra = extra
  }
}
