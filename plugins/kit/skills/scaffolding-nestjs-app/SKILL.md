---
name: scaffolding-nestjs-app
description: Use when the user asks to create, scaffold, bootstrap, or add a new NestJS application or service — standalone or as a new app inside an Nx monorepo — including requests phrased as "make/create a new Nest app/service". Applies whenever the new app needs pino logging, a global exception filter + unified API response interceptor, this author's ESLint/Vitest/pre-commit/pre-push conventions, and baseline Dockerfile/docker-compose/Makefile/.env.example deployment files wired up.
---

# Scaffolding a new NestJS app

## When to use

- User asks to create a new NestJS app/service/microservice from scratch.
- User asks to add a new backend app to an existing Nx (or other) monorepo.
- NOT for adding a feature/module to an already-scaffolded app — this is the initial bootstrap only.

## Create the app

Run from the target repository root; `<base>` is this skill's base directory:

```bash
node <base>/../../tools/nest-scaffold/cli/main.mts create <app-name>
```

One command builds the whole baseline: the app itself, pino logging, the unified API response, ESLint/Prettier,
Vitest, git hooks, Docker/Compose/Makefile, `.env.example` and the conventions in `CLAUDE.md`/`AGENTS.md`. Ask for the
app name if it was not given. Add `--with http` when the app calls other HTTP APIs and `--with auth` when it needs JWT
or session cookies. `--dry-run` lists the packages without changing anything.

Answer by the `result` field:

- `needs-input` — nothing was changed. Ask the user every question from `questions` and rerun with the answers as the
  named flags. Never pick an answer yourself.
- `blocked` — a precondition failed; report `error`.
- `failed` — report `error`, `done` and `pending`. There is no rollback or resume.
- `ok` — report `kept` files if present, then handle `manual`.

## Handle `manual`

The command never changes a config that was already in the repository. Each `manual` entry has `file`, `reason` and
`snippet`: merge the snippet into the file following its local style, or tell the user why it does not apply.

When `--response` found an implementation in a sibling app, move it into a shared lib and use it from both apps rather
than keeping two copies; answer `skip` and wire the shared one yourself.

## Verify

Build, lint and test the new app, start it and call `GET /api/health` (`/api/v1/health` with versioning). With
`LOG_PRETTY=true` the log must be colorized single lines, not raw NDJSON.

## When you add code to the new app

- The app is ESM: every relative import carries the `.js` extension.
- A new env variable goes into the Joi schema, `.env.example` and the compose service (in a monorepo also
  `devops/.env.example`).
- If the app registers `@nestjs-modules/ioredis` or a BullMQ `@Processor`, attach `error` listeners that log through
  pino (`@OnWorkerEvent('error')` on the processor; a small module with `@InjectRedis()` calling
  `redis.on('error', ...)`) — otherwise ioredis and BullMQ fall back to `console.error`.
