export const EXIT = { OK: 0, FAILURE: 1, USAGE: 2 } as const

export class CliError extends Error {
  kind: string
  exit: number

  constructor(message: string, kind: string, exit: number = EXIT.FAILURE) {
    super(message)
    this.kind = kind
    this.exit = exit
  }
}

export const cut = (value: string, max = 200): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value)

export const mask = (text: string, ...secrets: (string | undefined)[]): string =>
  secrets.reduce<string>((out, secret) => (secret ? out.split(secret).join('***') : out), text)
