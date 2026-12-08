export type Command = 'setup' | 'install' | 'status' | 'doctor' | 'update' | 'adapters' | 'registry-validate' | 'generate'
type Def = { label: string; flags: string[]; valueFlags: string[]; synopsis: string }
// Единая таблица оболочки: разбор, allow-list флагов и справка (общая и командная) печатаются из неё.
const DEFS: Record<Command, Def> = {
  setup: { label: 'setup', valueFlags: [], flags: ['--text'],
    synopsis: 'kit setup [--text] — подготовка машины уже подключённого (клонированного) проекта; первичное подключение кита к проекту — setup.sh' },
  install: { label: 'install', valueFlags: ['--agents'],
    flags: ['--agents', '--bootstrap', '--no-buttons', '--dry-run', '--text'],
    synopsis: 'kit install [компоненты…] [--agents <a,b,c>] [--bootstrap] [--no-buttons] [--dry-run] [--text] — применить адаптеры и исполнить шаги (--bootstrap: хуки/зависимости/defaults/legacy)' },
  status: { label: 'status', valueFlags: ['--agents'], flags: ['--agents', '--text'],
    synopsis: 'kit status [--agents <a,b,c>] [--text] — объяснить состояние доставки (read-only)' },
  doctor: { label: 'doctor', valueFlags: ['--agents'], flags: ['--agents', '--text'],
    synopsis: 'kit doctor [--agents <a,b,c>] [--text] — диагностика' },
  update: { label: 'update', valueFlags: ['--agents', '--from-sha'], flags: ['--agents', '--text', '--from-sha', '--preview', '--rollback'],
    synopsis: 'kit update [--agents <a,b,c>] [--from-sha <sha>] [--preview] [--rollback [--preview]] [--text] — обновление submodule и переприменение; --preview — предпросмотр; --rollback — возврат к предыдущему состоянию' },
  adapters: { label: 'adapters', valueFlags: ['--repo-root'], flags: ['--text', '--repo-root'],
    synopsis: 'kit adapters [--text] [--repo-root <path>] — каталог потребителей' },
  'registry-validate': { label: 'registry validate', valueFlags: ['--repo-root'], flags: ['--text', '--repo-root'],
    synopsis: 'kit registry validate [--text] [--repo-root <path>] — паритет-гейт' },
  generate: { label: 'generate', valueFlags: ['--repo-root'], flags: ['--check', '--text', '--repo-root'],
    synopsis: 'kit generate [--check] [--text] [--repo-root <path>] — генерация артефактов из реестра' },
}
const COMMANDS = Object.keys(DEFS) as Command[]
const HELP = 'Справка: kit --help | kit <command> --help'
const CODES = 'коды: 0 — успех; 1 — часть работы не выполнена; 2 — не выполнилась (вызов/окружение/реестр)'
export function generalHelp(): string { return ['kit — единая точка входа набора конвенций', '', ...COMMANDS.map(c => '  ' + DEFS[c].synopsis), '', CODES, '', HELP, ''].join('\n') }
export function commandHelp(command: Command): string { return [DEFS[command].synopsis, '', `флаги: ${DEFS[command].flags.join(', ')}`, ''].join('\n') }
export type ParsedArgs = { ok: true; command: Command; flags: Record<string, string | boolean>; positionals: string[] } | { ok: false; message: string }
export function parseArgs(argv: string[]): ParsedArgs {
  let command: Command; let from = 1
  if (argv[0] === 'registry' && argv[1] === 'validate') { command = 'registry-validate'; from = 2 }
  else {
    command = COMMANDS.find(c => c === argv[0]) as Command | undefined
    if (!command) return { ok: false, message: `неизвестная команда «${argv[0] ?? ''}»; ${HELP}` }
  }
  const def = DEFS[command]
  const flags: Record<string, string | boolean> = {}; const positionals: string[] = []
  for (let i = from; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help') return { ok: true, command, flags: { ...flags, help: true }, positionals }
    if (a.startsWith('-')) {
      if (!def.flags.includes(a)) return { ok: false, message: `флаг ${a} недопустим для ${def.label}; ${HELP}` }
      if (def.valueFlags.includes(a)) { const v = argv[++i]; if (v === undefined || v.startsWith('-')) return { ok: false, message: `${a} требует значение; ${HELP}` }; flags[a] = v } else flags[a] = true
    } else positionals.push(a)
  }
  return { ok: true, command, flags, positionals }
}
