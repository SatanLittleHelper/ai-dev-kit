import type { Disagreement, TaskState } from './types.mts'

const NOTE_LIMIT = 1500

const clip = (note: string): string => note.length > NOTE_LIMIT ? `${note.slice(0, NOTE_LIMIT)}…` : note

// Документы, закрытые без показа человеку с неснятыми замечаниями ревью. Список остаётся в задаче до её конца.
export function recordDisagreement(state: TaskState, entry: Disagreement): void {
  state.disagreements = [...(state.disagreements ?? []).filter(item => item.stage !== entry.stage), entry]
}

// Строки для рабочего пакета стадии, на которой подключён человек: агент обязан сообщить пользователю эти разногласия до показа.
export function disagreementInstructions(state: TaskState): string[] {
  const items = state.disagreements ?? []
  if (items.length === 0) return []
  const list = items.map(item => `- ${item.stage} (${item.target}):\n${clip(item.note)}`).join('\n')
  return [`Перед показом сообщите пользователю замечания, с которыми ревью агентом не сошлось: эти документы закрыты без показа человеку. Назовите документ, замечание и позицию сторон, не пересказывайте мимоходом.\n${list}`]
}
