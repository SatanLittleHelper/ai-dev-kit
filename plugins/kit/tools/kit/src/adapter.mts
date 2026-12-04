import type { Agent, RegistryEntry } from './types.mts'

// Артефакт — полный текст сформированного файла; путь относительный.
export type Artifact = Readonly<{ path: string; content: string }>

// Адаптер агрегирует записи самостоятельно (несколько компонентов → один манифест);
// применение переопределений delivery — уже ответственность формата потребителя.
export type Adapter = {
  id: Agent
  project(
    entries: readonly Readonly<RegistryEntry>[],
    existingFiles: Readonly<Record<string, string>>,
  ): readonly Artifact[]
}

// Исключение доставки (`delivery.<agent> === false`) отсекается до вызова адаптера,
// чтобы ни один потребитель не получил компонент, исключённый из его канала.
export function projectArtifacts(
  adapter: Adapter,
  entries: readonly Readonly<RegistryEntry>[],
  existingFiles: Readonly<Record<string, string>>,
): readonly Artifact[] {
  return adapter.project(
    entries.filter(entry => entry.delivery?.[adapter.id] !== false),
    existingFiles,
  )
}
