import { Plugin } from "@opencode/plugin/tui"

// Аналог mods/quick-actions для Claude Code: кликабельные кнопки в футере промпта
// OpenCode, каждая запускает скилл кита. Кнопки шлют в сессию промпт с skills-вложением
// (POST /api/session/{id}/prompt, поле skills[].id) — в OpenCode ID скилла = имя папки,
// без префикса `kit:`. Ставится по умолчанию install-opencode.sh (отключение —
// --no-buttons). Плагин грузится на старте TUI и в headless/cloud-сессии не проверяется.
const ACTIONS = [
  {
    key: "pr-dashboard",
    label: "PR dashboard",
    skill: "forgejo-pr-dashboard",
    text: "Покажи дашборд открытых PR текущего проекта (скилл forgejo-pr-dashboard).",
  },
  {
    key: "roadmap",
    label: "Roadmap",
    skill: "roadmap",
    text: "Вызови скилл roadmap: покажи status и предложи следующий готовый чекпоинт.",
  },
] as const

async function runSkill(context: any, action: (typeof ACTIONS)[number]): Promise<void> {
  try {
    const sessionID = await resolveSession(context)
    await context.client.session.prompt({ sessionID, text: action.text, skills: [{ id: action.skill }] })
  } catch (error) {
    context.ui.toast.show({ message: `Не удалось запустить скилл ${action.skill}: ${String(error)}`, variant: "error" })
  }
}

// OpenCode создаёт сессии лениво: на свежем старте TUI сидит на home, и сервер ещё
// не создал ни одной сессии — поэтому старый фолбэк list()[0] не находил id и кнопка
// ошибкивалась «нет активной сессии». Ищем сессию в текущем роуте (и в кеше props
// слота), а не нашли — создаём под текущий location и переходим в неё.
async function resolveSession(context: any): Promise<string> {
  const sessionID = context.ui.router.current()?.sessionID ?? context.__kitActiveSession
  if (sessionID) return sessionID
  const location = context.location ?? context.data.location.default()
  const created = await context.client.session.create({ location: { directory: location.directory } })
  const id = created?.data?.id ?? created?.id
  if (!id) throw new Error("session.create не вернул id")
  context.__kitActiveSession = id
  context.ui.router.navigate({ type: "session", sessionID: id })
  return id
}

export default Plugin.define({
  id: "ai-dev-kit.quick-actions",
  setup(context) {
    try {
      return context.ui.slot({
        append: "prompt.footer",
        // props слота содержат sessionID текущей сессии — запоминаем его для runSkill.
        render: (props: { sessionID?: string }) => {
          if (props?.sessionID) context.__kitActiveSession = props.sessionID
          return (
            <>
              {ACTIONS.map((action) => (
                <box
                  key={action.key}
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseDown={() => void runSkill(context, action)}
                >
                  <text fg={context.theme.text.base}>[{action.label}]</text>
                </box>
              ))}
            </>
          )
        },
      })
    } catch (error) {
      console.error("ai-dev-kit quick-actions-opencode: не удалось зарегистрировать кнопки", error)
      return () => {}
    }
  },
})
