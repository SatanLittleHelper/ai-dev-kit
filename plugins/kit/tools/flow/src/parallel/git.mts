import { spawnSync } from 'node:child_process'

// Вывод git в корне репозитория; при ошибке запуска пустая строка.
export const defaultGit = (root: string) => (args: string[]): string => (spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout ?? '').trim()
