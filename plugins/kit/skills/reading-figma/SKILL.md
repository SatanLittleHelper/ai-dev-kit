---
name: reading-figma
description: >-
  Use when the user gives a figma.com/design link and asks to read the mockup, implement UI from it, find a screen in it, take icons or images from it, or make a reference image for screenshot tests — "сверстай по макету", "посмотри макет", "найди экран", "сделай эталон", "implement this design".
---

# Reading Figma

Reads a mockup through the Figma REST API and a local cache. `<base>` is «Base directory for this skill».

```bash
node <base>/../../tools/figma/cli/main.mts pull '<link>' [--page <name>]
node <base>/../../tools/figma/cli/main.mts find <text>
node <base>/../../tools/figma/cli/main.mts read <node…> [--depth <n>] [--max-bytes <n>]
node <base>/../../tools/figma/cli/main.mts render <node…> --format png|svg
node <base>/../../tools/figma/cli/main.mts fills <node…>
node <base>/../../tools/figma/cli/main.mts status
node <base>/../../tools/figma/cli/main.mts refresh '<link>'
node <base>/../../tools/figma/cli/main.mts baseline <node> --out <path.png>
node <base>/../../tools/figma/cli/main.mts check <references dir>
node <base>/../../tools/figma/cli/main.mts clean [<file>]
```

Add `--file <key>` when a node id exists in several cached files.

## Requests are scarce

A view-only seat has about 20 `pull` / `render` / `refresh` requests per month. `find` and `read` are free.

- Pull a whole page once rather than frame by frame; render several nodes in one command.
- At the start of a task run `status`. If an entry is `outdated`, say so and ask before `refresh`.
- Report `requestsThisMonth` after spending. It counts only this computer.
- `find` sees only cached pages (`notCachedPages`, `pagesUnknown`): «not found» is not «does not exist».

## Reading

1. `pull` the link, then `render <node> --format png` and look at the file.
2. `read <node> --depth 2`, then `read` the blocks you build. Never read cache JSON or a whole-frame SVG into the chat.
3. Report `unsupported` and `mixedVersions` to the user; never guess values.
4. Listed fonts are not downloaded: check that the project has them.
5. Icons and vector blocks: `render … --format svg`. Raster images: `fills`.

## Acting on the answer

| Answer | Action |
|---|---|
| `needs-input` | Ask exactly the `question`. For the token, the user sets `FIGMA_TOKEN` themselves; never ask to paste it in chat, never print it. |
| `rate-limit` | Tell the user when to retry; keep working from the cache. |
| `version` | Offer `refresh`. |
| `access`, `not-found`, `render`, `size` | Tell the user the message; for missing images ask for the files, do not substitute them. |
| `busy` | Wait and retry once. |

## Reference for screenshot tests

The Figma PNG is the reference; follow «Visual e2e against mockups» in the project rules.

- `baseline <node> --out <dir>/references/<page>/<state>.png`; commit it together with `<state>.figma.json`.
- While the answer says `unverified`, ask the user to compare the image with the mockup.
- `deviceScaleFactor: 2`, `scale: 'device'`, viewport = frame size.
- Fix fonts, clock and time zone, disable animations, mock the API with the texts from the mockup.
- `maxDiffPixelRatio: 0.001` is set once in the Playwright config. Fix explainable differences first; if the page still does not fit, show the diff and ask. Never raise it yourself.
- Never run `--update-snapshots` for these tests on your own. The only exception is «App screenshot as the reference» in the project rules, after the user's approval; keep the Figma PNG as `<state>.mockup.png`.
- Propose running `check <dir>` before and after the visual tests (also after a failed run) and in CI.
- Otherwise update a reference only with a new mockup.
