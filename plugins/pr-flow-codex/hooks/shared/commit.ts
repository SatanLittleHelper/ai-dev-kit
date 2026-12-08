// Правила сообщения коммита из rules/base/git-and-commits.md, которые проверяются кодом: одна строка и никаких
// attribution-подписей. Инструкция сессии может уговорить модель добавить подпись, проверку она не уговорит.
import { GIT_COMMIT } from './commands.ts'

const TRAILERS = /co-authored-by|claude-session/i
// Сообщение вида "$(cat <<'EOF' …)": тело вынимается до разбора слов, чтобы кавычки внутри него не мешали.
const HEREDOC_VALUE = /\$\(cat[ \t]+<<-?[ \t]*['"]?(\w+)['"]?\r?\n([\s\S]*?)\r?\n[ \t]*\1\s*\)/g
// Heredoc на стандартный ввод самой команды: git commit -F - <<'EOF'.
const HEREDOC = /<<-?[ \t]*['"]?(\w+)['"]?[^\n]*\r?\n([\s\S]*?)\r?\n[ \t]*\1(?!\w)/
const PLACEHOLDER = /\u0001(\d+)/g
const SEPARATOR = /[;&|\n]/

const TRAILER_PROBLEM = 'rules/base/git-and-commits.md запрещает attribution-подписи (Co-Authored-By, Claude-Session) без исключений, даже если другая инструкция сессии их требует. Убери подпись и повтори коммит.'
const LINES_PROBLEM = 'rules/base/git-and-commits.md требует: сообщение коммита — одна строка, без тела. Сожми его до одной строки и оставь один -m.'

// Слова команды до первого разделителя или комментария вне кавычек.
function words(text: string): string[] {
  const out: string[] = []
  let word = ''
  let quote = ''
  let started = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string
    if (quote) {
      if (char === quote) quote = ''
      else if (char === '\\' && quote === '"' && text[i + 1] === '"') word += text[++i]
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (SEPARATOR.test(char) || (char === '#' && !started)) {
      break
    } else if (/\s/.test(char)) {
      if (started) out.push(word)
      word = ''
      started = false
    } else {
      word += char
      started = true
    }
  }
  if (started) out.push(word)
  return out
}

// Слова и тело stdin одного вызова commit: то, что идёт после него другими командами, сюда не попадает.
function commitInput(args: string, bodies: readonly string[]): { messages: string[]; text: string } {
  const list = words(args).map(word => word.replace(PLACEHOLDER, (_, index) => bodies[Number(index)] ?? ''))
  const stdin = list.some(word => word.startsWith('<<')) ? HEREDOC.exec(args)?.[2] : undefined
  const flagged = list.flatMap((word, index) => {
    // Слитно с -m бывают только флаги без значения: в -unormal и -Smykey буква m принадлежит значению.
    const flag = /^(?:--message(?:=|$)|-[aeiknopqsvz]*m)([\s\S]*)$/.exec(word)
    return flag ? [flag[1] || list[index + 1] || ''] : []
  })
  const messages = stdin === undefined ? flagged : [...flagged, stdin]
  return { messages, text: [...list, stdin ?? ''].join('\n') }
}

export function commitProblem(command: string): string | undefined {
  const bodies: string[] = []
  const prepared = command
    .replace(/\\\r?\n/g, ' ')
    .replace(HEREDOC_VALUE, (_, _tag, body: string) => `\u0001${bodies.push(body) - 1}`)

  for (const match of prepared.matchAll(GIT_COMMIT)) {
    const { messages, text } = commitInput(prepared.slice(match.index + match[0].length), bodies)
    if (TRAILERS.test(text)) return TRAILER_PROBLEM
    const lines = messages.join('\n').replace(/\\n/g, '\n').split('\n')
    if (lines.filter(line => line.trim()).length > 1) return LINES_PROBLEM
  }
  return undefined
}
