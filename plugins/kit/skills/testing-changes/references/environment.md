# Environment

## Preconditions

Run `preflight`. It checks the infrastructure and leftovers of a previous run and returns the apps to start.

- `blocked`: report the reason and stop. Never start infrastructure. If a previous run recorded a live process without its start time, check who owns the process before stopping it.
- `needs-input` with `apps`: processes of a previous run are alive. Offer `stop`, then repeat.
- `needs-input` without `apps`: nothing to probe the infrastructure with. Ask the user for `testing.infraCheck`. A command that only validates configuration (`docker compose config`) proves nothing.
- `suggestedInfraCheck` present: show it in the test plan and offer to save it as `testing.infraCheck`.

## Project config (`.claude/dev-conventions.json`)

```json
{
  "testing": {
    "infraCheck": "nc -z localhost 5432",
    "maxWebUrl": "https://web.max.ru",
    "maxBotName": "<bot title in the Max chat list>",
    "apps": [
      { "name": "miniapp-gate", "start": "npm run start:miniapp-gate", "ready": { "port": 3003 } },
      { "name": "max-bot", "start": "npm run start:max-bot", "ready": { "log": "standalone mode" } }
    ],
    "surfaces": [
      { "paths": "apps/miniapp-gate/**", "kind": "api" },
      { "paths": "apps/miniapp/**", "kind": "max-miniapp" },
      { "paths": "apps/max-bot/**", "kind": "max-bot" }
    ],
    "e2e": [
      { "paths": "apps/miniapp-e2e/**", "command": "npx nx run miniapp-e2e:e2e" }
    ]
  }
}
```

`ready` is one of `{ "port": N }`, `{ "url": "..." }`, `{ "log": "<substring>" }`. Never invent ports or log lines. An app without a known `ready`: read its entry point for the port (`PORT`, `listen`) or its startup log for a ready line, and put that proposal into the plan's "Apps to start" section for the user to confirm. No secrets in the config.

`e2e` (optional) lists existing automated e2e suites; they are not used in a run — the set is verified by pre-push and CI (see `test-plan.md` § 3).

Write the config only after the user agrees.

## Playwright MCP and the Max login

Only when the plan has `web`, `max-bot` or `max-miniapp` tests.

1. Get the effective launch arguments of the Playwright MCP server with your environment's own means (print only that server's entry) and run `browser-check --args="<arguments>"`.
2. `blocked`: show the user the exact change to those arguments (`--headless --user-data-dir ~/.cache/playwright-mcp-profile`, no `--isolated`), apply it only after they agree and never while a Playwright test is running, and tell them to restart the agent. Until then continue in the mode the MCP already has.
3. Login (headless by default): open `testing.maxWebUrl` (default `https://web.max.ru`) with Playwright and take a snapshot. The chat list visible means logged in: go on. The login screen (phone number prompt, "Войти по QR-коду") means not logged in, and a headless browser cannot show it. Open a visible window only for the login:
   1. `browser_close` to release the profile lock.
   2. Open a visible browser on the same profile outside MCP: `npx playwright open --user-data-dir <profile-dir> <maxWebUrl>`. If that flag is unavailable, run a short script with `playwright-core`: `chromium.launchPersistentContext(<profile-dir>, { headless: false })`, `page.goto(<maxWebUrl>)`, keep the window open.
   3. Ask the user to log in themselves and close the window; wait for their confirmation.
   4. Reopen Max in the MCP browser and snapshot to confirm the chat list is visible.
4. Login lost although a profile is configured: the likely cause is the profile directory being locked by another browser instance. Report it; do not retry in a loop.

## Start the apps

Run `start --plan <saved plan> --run <run from inspect>`. It starts every app and waits until each is ready; it can take several minutes per app, so run it in the background if your shell limits command time.

- `needs-input`: an app has no `ready`. Read its entry point for the port (`PORT`, `listen`) or a startup log line, note it in the plan's apps section, and repeat with `--ready <name>=<port|url|log>:<value>`. Never invent values.
- `failed`: an app did not become ready. Show `logTail`, then run `stop`.
- `owned: false` in the answer: someone else's app; it is left running.
- To retry a live run, reuse its plan path and run ID. Stop it before starting a different run.

## Teardown

The apps stay up while the user reviews the report, so a re-check is possible. Run `stop` when `summary` answers `showReport: false`, when the user approves the report, dismisses the review or cancels, and right away when the run aborts. `failed`: show the busy ports and processes and ask the user; do not kill unknown processes.

Only after a clean pass (`showReport: false`) or an approved report: run `cleanup` and say in one line which files it deleted. Never commit the deletions unless the user asks.
