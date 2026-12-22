---
name: reading-external-pages
description: >-
  Use when the user gives a link to a Confluence page or another public web page and asks to read it, find a fact in it, or summarize it — "прочитай страницу", "что написано по ссылке", "найди в Confluence", "read this page" — or asks to find Confluence pages by keywords when there is no link ("найди страницу в Confluence", "search confluence"). Keeps the page body out of the main chat.
---

# Reading external pages

Saves the page to a file under `tmp/pages/` and returns only a short outline. The page body never enters the main chat until you ask for a piece of it.

## The CLI

`<base>` is the skill's base directory («Base directory for this skill»). The CLI lives in the same plugin, there is no copy in the skill:

```bash
node <base>/../../tools/pages/cli/main.mts search "<ключевые слова>"
node <base>/../../tools/pages/cli/main.mts fetch <url или pageId>
node <base>/../../tools/pages/cli/main.mts outline <id>
node <base>/../../tools/pages/cli/main.mts read <id> [--section <title> [--section-index <n>]] [--lines <from-to>] [--max-bytes <n>]
node <base>/../../tools/pages/cli/main.mts list
node <base>/../../tools/pages/cli/main.mts clean [<id>]
```

Every command prints JSON. `fetch` returns `id`, the path of the saved file, size, the outline, loss counters and `warnings`. Show the user the title, the size and the outline lines that matter; never paste the page. `search` answers `query`, `items` (up to 10) and a numeric `more`.

## How to read

0. Если ссылки нет, а просят «найди страницу в Confluence»: выполни `search "<ключевые слова>"`, покажи пользователю `items` (заголовок и пространство), по его выбору открой страницу `fetch <pageId>` (надёжнее) или `fetch <url>`.
1. Run `fetch <url>`. Do not use `mcp-atlassian`, WebFetch or `curl` for the same link: they return the whole page into the chat.
2. Pick sections from the outline and run `read <id> --section "<title>"`. Read only what the question needs; do not read the page from top to bottom.
3. If `read` answers `truncated: true`, continue from `next` with `--from <line>:<offset> --to <to>` only when the rest is needed. Every `read` answer carries `revision`; if it differs from the previous one, the page was fetched again in between, so restart the reading instead of continuing.
4. To summarize a large page where you have a subagent, give it the file path from `fetch` and the question, and ask for an answer of at most 2 KB. Where you have no subagent, summarize by reading sections with `read`.
5. When the task is done, offer `clean <id>`; saved pages can be private.

## Acting on the answer

| Answer | Action |
|---|---|
| `ok` from `search` | `items` — показать пользователю (заголовок + пространство). `more > 0` — совпадений больше: предложи уточнить запрос. Пустой `items` — страницы не найдены. Выбранную страницу открой `fetch <pageId>`. |
| `ok` | Use the outline. `warnings: ["short"]` — the page is small, read it; `looksDynamic` — check the text through `read` before trusting it. Non-zero `losses` (unknown macros, attachments, `containerFallback`) are reported to the user in one line. |
| `needs-input` | Ask the user exactly what the `question` says (set `pages.confluence.baseUrl` and `CONFLUENCE_PERSONAL_TOKEN`, or choose among the listed pages). Never ask for the token in chat, never print it. |
| `error`, `kind: access` | Tell the user the page is not accessible with the current token. |
| `error`, `kind: empty` | The text could not be extracted (a JavaScript page or a login page). Tell the user. |
| `error`, `kind: network` | Retry once, then tell the user. |
| `error`, `kind: unprotected` | `tmp/pages` could be committed: tell the user the message and stop. |

The CLI fetches any http(s) address you give it, including internal ones; do not pass links the user did not provide. Links with a login or password are refused, and only text types up to 5 MB are saved.

An alternative tool (MCP, WebFetch, a browser) puts the whole page into the chat. Use one only after the user agrees, and warn them about it. If Node 24 is unavailable, say so and ask before using another tool.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | The request failed (network, access, empty page) |
| 2 | Wrong usage, or a missing setting (`needs-input`) |
