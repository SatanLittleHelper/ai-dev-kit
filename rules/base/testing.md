# Testing Philosophy

These rules define what to test and how to assert. The execution order is in `rules/base/test-execution-policy.md`.

## Scope

| Layer | Unit test? |
|---|---|
| Services with branching/orchestration logic | **Yes** |
| Guards, validation, fallback and error-handling branches | **Yes** |
| UI components | **No** — cover delegated behavior through the service/store layer. Exception: a shared UI-kit library with Storybook — cover component behavior with Playwright e2e over Storybook stories (stories are the fixtures, specs live in a separate `*-e2e` project) |
| Markdown files (rules, skills, docs, plans, roadmaps) | **No** — no tests and no grep-style checks; verify by reading the diff |
| Repositories/DAOs with query logic (filters, `include`/joins, raw SQL, transactions, conditional writes, branches) | **Yes, integration** — a test against a real database, never a mocked client; required for full TDD |
| Thin repositories (plain create/read/update/delete wrappers with no logic of their own) | **No** — cover through the calling service |
| Application pages and user flows | **Yes, e2e** — a fast e2e with a mocked API for page behavior; a full-stack e2e only for cross-system scenarios; a page that has a mockup also gets a visual e2e (see "Visual e2e against mockups") |
| Thin outbound API clients | **No** — test how the caller uses the result |
| Pure row/payload → domain mappers (only field assignment/`?? default`) | **No** |

A UI-kit library never gets unit tests for components. Its behavior (clicks, input, keyboard, aria states) is covered by e2e specs that open Storybook stories by URL; this is the only component-level testing scenario for it.

Skipped layers must still be covered indirectly where their behavior affects a tested caller. The exclusions above are specific; other decision points default to unit tests.

## Smoke e2e on pull requests

This applies to a project whose page e2e are split between pull requests and a scheduled run.

- Each fast page spec has one or two tests tagged `{ tag: '@smoke' }`: the page opens with data, and its main action sends the right request.
- A pull request runs only that set (`--grep @smoke`); the scheduled run executes everything.
- The tag goes on an existing behavior test. Do not write a separate smoke test.
- UI-kit e2e over Storybook are not reduced to a smoke set: they run whole when the kit changes.
- The project lists its page specs in `testing.smoke.specs` (`testing.smoke.exclude` for screenshot specs). The pre-push hook then rejects a push while a listed spec has no `@smoke` test; CI runs the same check with `node .shared-rules/configs/smoke.mjs`; the script is copied into the project with the lint configs, so CI does not need the kit submodule.

## File Names

A test file name ends with `.spec.ts`; the kind of the test goes before it, separated by a dot. Never join the kind with a hyphen (`-spec.ts`): tools that find tests by `.spec.` do not recognize such files.

| Kind | File name |
|---|---|
| Unit | `<name>.spec.ts` |
| Integration | `<name>.integration.spec.ts` |
| Backend e2e | `<name>.e2e.spec.ts` |

The unit runner config excludes the integration and e2e patterns, since its own `*.spec.ts` glob matches them.

## Coverage

Cover the happy path and every meaningful failure, validation, fallback, timeout, upstream-error, non-`Error` rejection, or unexpected-result branch present in the code. A `try/catch`, null-check, or conditional early return normally means at least two cases.

For async dependencies, cover timeout and upstream failure when the code has behavior for them. Do not add tests for branches the code does not implement.

## Missing Test Infrastructure

If the layer a change needs has no test infrastructure in the project (no integration target for a repository with query logic, no fast e2e for a page, no scoped run command), stop. Say which layer is blocked, state that full TDD is impossible for it without the infrastructure, and propose a preparatory task that adds it.

Do not silently fall back to a weaker layer: covering a repository only through its service with a mocked client, or skipping the page test. Fall back only when the user explicitly chooses it, and record that choice in the plan.

## Assertions

- Never index mock history (`mock.calls[0][1]`); use `toHaveBeenCalledWith` or `toHaveBeenNthCalledWith`.
- Never assert logger/`console` calls. Assert observable behavior: return value, resolution/rejection, thrown error, or calls that must or must not occur. If logging is the only effect, accept the weaker guard.
- Apply the tautology check: delete a test if it would pass with the method replaced by `return mockResult` or with its logic hardcoded.
- Reuse shared fixtures/mocks before creating new ones.
- Test data and test values (seed rows, fixture literals, timeouts of a test config) are defined in the test file or in a test-support file next to it. A value used in several places gets a local named constant; a one-off literal and plain numbers may stay inline (magic numbers are allowed in tests). Do not extract them into a `*.constants.ts` file — those are for production constants.
- In mixed-stack repos, use a DOM environment only for browser suites; keep backend suites on Node.
- Test descriptions use the user's communication language (default: Russian).
- Cast mocks/fixtures as `unknown as Type`, never `as any`.
- Playwright: to check that a disabled element ignores a click, use `locator.dispatchEvent('click')`, never `click({ force: true })` (`playwright/no-force-option`). `force` bypasses actionability checks; `dispatchEvent` sends the event directly and still proves the element does not react.

## Visual e2e against mockups

A page or state that has a mockup gets a screenshot test next to its behavior e2e: the page rendered with a mocked API is compared against a reference image. The mockup is the reference by default.

- The reference image is committed in a `references/<page>/` folder next to the page's visual spec. A test run never records its own baseline: it proves nothing until a person has compared it with the design.
- File `*.visual.fast.spec.ts` next to the page's fast spec; one test per mockup state.
- Screenshots are rendered only in the official Playwright Docker image (`mcr.microsoft.com/playwright:v<installed Playwright version>-noble`), locally and in CI: each OS rasterizes text differently, so a reference recorded on macOS or Windows fails on Linux. Locally only the browser runs in the container (`playwright run-server` inside it, `use.connectOptions` with `exposeNetwork: '<loopback>'` in the config); the runner and the dev server stay on the host. In CI the whole job runs in that image.
- Launch Chromium with `--font-render-hinting=none`: the default headless Linux hinting spaces letters unevenly and moves line breaks. `run-server` drops client launch args unless it is started with `--unsafe`; publish its port on `127.0.0.1` only.
- Also turn subpixel antialiasing off with a fontconfig file mounted as `/etc/fonts/local.conf` (`antialias` true, `rgba` none, `lcdfilter` lcdnone), in CI too: without it Linux draws coloured fringes around glyphs that neither the mockup nor macOS has. With both settings a mockup can match in Linux, so compare with the mockup before falling back to an app screenshot.
- Screenshot specs have their own Playwright config and target, so no other run can compare or record them with a local browser and the rest of the e2e tests need no Docker.
- Never work around a cross-platform mismatch with per-OS references or a higher tolerance.
- Viewport equals the mockup size divided by `deviceScaleFactor`; the clock, time zone and fonts are fixed, animations are disabled.
- The tolerance and the shared snapshot options (`animations: 'disabled'`, `caret: 'hide'`, `scale: 'device'`, `maxDiffPixelRatio: 0.001`, i.e. 0.1%) are set once in `expect.toHaveScreenshot` of the Playwright config; specs call `toHaveScreenshot` with only the reference path, with no tolerance of their own. Never raise it above 0.1% on your own: if the page cannot fit, ask the user.
- Update a reference only together with a new mockup or through "App screenshot as the reference" below, never to make a red test green.

### App screenshot as the reference

A browser and a design tool do not round text the same way, so a correct page can still miss the mockup. Only then, and only when the user approves it, the app screenshot replaces the mockup as the reference. It is a last resort, not a way to finish a task.

1. Fix every difference that comes from the code first: size, spacing, color, text, data of the mocked API.
2. Show the user the comparison of the current reference (or mockup) with the screenshot that would replace it, in a form that overlays them: the Playwright HTML report with its Diff and Slider tabs. Build it without touching the references: a temporary config with `snapshotPathTemplate` pointing at a copy of the images to compare against, `maxDiffPixelRatio: 0` and its own HTML report folder, run with `--update-snapshots=none`; delete the config afterwards.
3. List every known difference for each screen and why the code cannot remove it.
4. Wait for an explicit approval of these screens. An approval does not carry over to other screens or to a later change.
5. Update only the approved specs (`--update-snapshots=all` with their paths), and keep the mockup next to the reference as `<name>.mockup.png`, so the comparison can be repeated.

Every later update of such a reference goes through the same comparison, old reference against new screenshot.

### Running screenshot tests and showing the report

- Run the screenshot target to completion in one call and read its summary. Never start it with `&`, wait with `sleep` and `kill` it: the kill skips Playwright's teardown and leaves the browser container holding its port.
- Build an HTML report with `PLAYWRIGHT_HTML_OPEN=never` (`--reporter=html`): otherwise a failed run serves the report itself and never exits.
- Reuse an already running browser server (`reuseExistingServer: true` for its `webServer` entry), so a leftover container cannot fail the next run with "is already used".
- If a run was interrupted, check for a leftover container and stop the one you started.
- Before giving the user a report, confirm that it lists the expected tests and failures: a run that failed on startup still writes a report, with a global error and "No tests found". Then serve it with `npx playwright show-report <dir>` in a background call and give the URL.

## Common Mistakes

| Mistake | Fix |
|---|---|
| Spec for a component, thin repository, thin client, or pure mapper | Skip it; cover the caller where applicable. A UI-kit library with Storybook is the exception: its components get e2e specs over stories (see Scope) |
| Tests or grep-style checks for a Markdown edit | Skip them; read the diff |
| Repository with query logic covered only through a service test with a mocked client | Integration test against a real database; if the project has none, stop and insist on adding it |
| Happy path only | Add meaningful negative/validation/failure branches |
| `expect(fn.mock.calls[0][0])` | Use the matching call matcher |
| Logger assertion | Assert surrounding behavior |
| `mockObject as any` | Use `mockObject as unknown as Type` |
| Playwright `click({ force: true })` on a disabled element | Use `dispatchEvent('click')` |
| Seed/fixture values extracted to a `*.constants.ts` file | Keep them as local named constants in the test or test-support file |
| Page with a mockup covered only by text assertions | Add a visual e2e against the mockup image |
