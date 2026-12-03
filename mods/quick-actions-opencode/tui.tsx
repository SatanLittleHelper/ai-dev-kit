import { Plugin } from "@opencode/plugin/tui"

// Аналог mods/quick-actions для Claude Code: кликабельные кнопки в футере промпта
// OpenCode, каждая запускает скилл кита. Кнопки шлют в активную сессию промпт с
// skills-вложением (POST /api/session/{id}/prompt, поле skills[].id) — в OpenCode
// ID скилла = имя папки, без префикса `kit:`.
//
// ВНИМАНИЕ: плагин грузится на старте TUI и в headless/cloud-сессии не проверяется —
// включается в проектах только через install-opencode.sh --buttons. Живой тест пройден
// в TUI 2.4.3 (Orca, встроенный терминал): кнопки видны и шлют промпты.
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
    // ID активной сессии: из props слота, иначе последняя в списке.
    const sessionID = context.__kitActiveSession ?? context.data.session.list()?.[0]?.id
    if (!sessionID) {
      context.ui.toast.show({ message: "OpenCode: нет активной сессии для кнопки", variant: "error" })
      return
    }
    await context.client.session.prompt({ sessionID, text: action.text, skills: [{ id: action.skill }] })
  } catch (error) {
    context.ui.toast.show({ message: `Не удалось запустить скилл ${action.skill}: ${String(error)}`, variant: "error" })
  }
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
