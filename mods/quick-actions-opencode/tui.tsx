import { Plugin } from "@opencode/plugin/tui"

// Аналог mods/quick-actions для Claude Code: кликабельные кнопки над промптом
// OpenCode, каждая запускает скилл кита. Хоткеев нет (по решению). Кнопки вставляют
// в сессию промпт с упоминанием скилла `@<skill-id>` — в OpenCode скилл резолвится
// по голому ID папки (без префикса `kit:`).
//
// ВНИМАНИЕ: не проверено в реальном TUI (в headless/cloud-сессии отрисовку и клик
// проверить нельзя). Включать только после живого теста. Держим весь body под
// try/catch, чтобы ошибка плагина не ломала запуск OpenCode.
const ACTIONS = [
  { key: "pr-dashboard", label: "PR dashboard", skill: "forgejo-pr-dashboard" },
  { key: "roadmap", label: "Roadmap", skill: "roadmap" },
] as const

async function runSkill(context: any, skill: string): Promise<void> {
  try {
    // ID активной сессии: берём из props слота (см. render ниже) либо последнюю в списке.
    const sessionID = context.__kitActiveSession ?? context.data.session.list?.()?.[0]?.id
    if (!sessionID) {
      context.ui.toast.show({ message: "OpenCode: нет активной сессии для кнопки", variant: "error" })
      return
    }
    await context.client.session.prompt({ sessionID, text: `@${skill}` })
  } catch (error) {
    context.ui.toast.show({ message: `Не удалось запустить скилл ${skill}: ${String(error)}`, variant: "error" })
  }
}

export default Plugin.define({
  id: "ai-dev-kit.quick-actions",
  setup(context) {
    try {
      const dispose = context.ui.slot({
        append: "prompt.footer",
        // props слота могут содержать sessionID текущей сессии — запоминаем его для runSkill.
        render: (props: { sessionID?: string }) => {
          if (props?.sessionID) context.__kitActiveSession = props.sessionID
          const { Button } = context.ui.resolve?.() ?? {}
          return (
            <>
              {ACTIONS.map((action) =>
                Button ? (
                  <Button key={action.key} label={action.label} onPress={() => runSkill(context, action.skill)} />
                ) : (
                  // Fallback, если Button-виджета в этом API нет: кликабельный текст.
                  <box
                    key={action.key}
                    paddingLeft={1}
                    paddingRight={1}
                    onMouseDown={() => runSkill(context, action.skill)}
                  >
                    <text fg={context.theme?.text?.base ?? "#ffffff"}>{action.label}</text>
                  </box>
                ),
              )}
            </>
          )
        },
      })
      return () => dispose?.()
    } catch (error) {
      console.error("ai-dev-kit quick-actions-opencode: не удалось зарегистрировать кнопки", error)
      return () => {}
    }
  },
})
