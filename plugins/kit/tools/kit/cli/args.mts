export type Command =
  | 'help' | 'setup' | 'install' | 'status' | 'registry-validate' | 'adapters' | 'generate' | 'update' | 'doctor'
export type ParsedArgs =
  | { ok: true; command: Command; text: boolean; check: boolean; repoRoot?: string; agents?: string; fromSha?: string; preview?: boolean; rollback?: boolean }
  | { ok: false; message: string }

export function helpTree(): string {
  return [
    'usage: kit <команда> [аргументы]',
    '',
    'команды:',
    '  install [--agents <claude,codex,opencode>] [--text]',
    '      установка кита в текущий проект; управляемые файлы агентов пишет адаптер последним шагом',
    '      (коды: 0 — все шаги выполнены, 1 — часть шагов упала, 2 — установка не началась)',
    '  setup [--text]',
    '      подготовка машины уже подключённого (клонированного) проекта; первичное подключение — setup.sh',
    '      (коды: 0 — готово, 1 — есть ошибки, 2 — подготовка не началась)',
    '  status [--agents <claude,codex,opencode>] [--text]',
    '      инвентарь состояния кита в проекте (коды: 0 — состояние прочитано, 2 — диагностика невозможна)',
    '  doctor [--agents <claude,codex,opencode>] [--text]',
    '      диагностика установки: ошибки и как их исправить',
    '      (коды: 0 — ошибок нет, 1 — есть ошибки, 2 — диагностика невозможна)',
    '  update [--agents <claude,codex,opencode>] [--preview] [--rollback] [--text]',
    '      обновление кита в проекте; вопрос об агентах не задаёт; --preview показывает изменения без применения; --rollback возвращает версию до последнего обновления',
    '      (коды: 0 — обновлено, 1 — шаг упал, 2 — обновление невозможно или нужен выбор агентов)',
    '  adapters [--text] [--repo-root <path>]',
    '      каталог адаптеров реестра',
    '  registry validate [--text] [--repo-root <path>]',
    '      проверка реестра и паритета артефактов',
    '  generate [--check] [--text] [--repo-root <path>]',
    '      перегенерация артефактов из реестра',
  ].join('\n')
}

const AGENTS_VALUE = '<claude,codex,opencode>'

export function parseArgs(argv: string[]): ParsedArgs {
  let command: Command
  let from: number
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    command = 'help'
    from = argv.length
  } else if (argv[0] === 'registry' && argv[1] === 'validate') {
    command = 'registry-validate'
    from = 2
  } else if (argv[0] === 'setup' || argv[0] === 'install' || argv[0] === 'status' || argv[0] === 'adapters'
    || argv[0] === 'generate' || argv[0] === 'update' || argv[0] === 'doctor') {
    command = argv[0]
    from = 1
  } else {
    return { ok: false, message: `неизвестная команда «${argv[0]}»\n\n${helpTree()}` }
  }

  let text = false
  let check = false
  let repoRoot: string | undefined
  let agents: string | undefined
  let fromSha: string | undefined
  let preview = false
  let rollback = false
  for (let i = from; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--text') text = true
    else if (command === 'generate' && a === '--check') check = true
    else if (command === 'update' && a === '--preview') preview = true
    else if (command === 'update' && a === '--rollback') rollback = true
    else if (((command === 'install' || command === 'status' || command === 'update' || command === 'doctor') && a === '--agents')
      || (command === 'update' && a === '--from-sha')) {
      const v = argv[++i]
      if (v === undefined || v.startsWith('-')) return { ok: false, message: `${a} требует значение (${AGENTS_VALUE}); ${helpTree()}` }
      if (a === '--agents') agents = v
      else fromSha = v
    } else if ((command === 'setup' || command === 'install' || command === 'status') && a === '--repo-root') {
      return { ok: false, message: `--repo-root недоступен для ${command}: ${command} работает от текущего проекта\n\n${helpTree()}` }
    } else if (command !== 'update' && command !== 'doctor' && command !== 'setup' && command !== 'install' && command !== 'status' && a === '--repo-root') {
      const v = argv[++i]
      if (!v || v.startsWith('-')) return { ok: false, message: `--repo-root требует путь; ${helpTree()}` }
      repoRoot = v
    } else return { ok: false, message: `неизвестный флаг ${a}\n\n${helpTree()}` }
  }
  return { ok: true, command, text, check, repoRoot, agents, fromSha, preview, rollback }
}
