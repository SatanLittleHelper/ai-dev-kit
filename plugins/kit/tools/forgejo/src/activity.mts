import { dirname, join } from 'node:path'

export interface MarkShell {
  readFile(path: string): string
  writeFile?(path: string, text: string): void
  git?(args: string[]): { code: number; stdout: string }
}

// Основной чекаут, а не worktree: отметки должны пережить его удаление.
function marksPath(shell: MarkShell, number: number): string | null {
  const common = shell.git?.(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return common && common.code === 0 ? join(dirname(common.stdout.trim()), 'tmp', 'time', `pr-${number}.jsonl`) : null
}

function content(shell: MarkShell, path: string): string {
  try { return shell.readFile(path) } catch { return '' }
}

export function addMark(shell: MarkShell, number: number, now: Date): void {
  const path = marksPath(shell, number)
  if (!path || !shell.writeFile) return
  // Учёт времени не должен ломать команду, ради которой его вызвали.
  try { shell.writeFile(path, `${content(shell, path)}${JSON.stringify({ at: now.toISOString() })}\n`) } catch {}
}

// Основной чекаут определяется один раз на все PR задачи.
export function marksReader(shell: MarkShell): (number: number) => string[] {
  const first = marksPath(shell, 0)
  return number => first === null ? [] : content(shell, join(dirname(first), `pr-${number}.jsonl`)).split('\n').flatMap(line => {
    try { return [(JSON.parse(line) as { at: string }).at] } catch { return [] }
  })
}
