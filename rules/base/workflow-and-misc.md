# Workflow & Misc Code Style

## Avoid `let` with Later Reassignment

Do not declare a `let` and assign it later, including across `try/catch`. Extract the operation into a function and assign its result to a `const`. A `let` is acceptable for a genuinely loop-scoped or incremented value.

## Constants: Name Only What Needs a Name

Production code only: test code may use magic numbers and short literals freely.

- **No name needed:** self-evident literals (`slice(0, 3)`, `?? 0`, `i + 1`, `'utf-8'`, `100`) and a short string used once whose meaning is clear in place (a short error text in a one-off `throw`, a CSS class, an object key).
- **Name needed:** a numeric literal whose meaning is not obvious (durations, TTLs, intervals, retry counts, limits). Arithmetic from obvious units (`60 * 60 * 1000`) is fine, but give it a name too: `const TTL_MS = 60 * 60 * 1000`.
- **Raw SQL is always a named constant.** Used by one repository — a local `const` at the top of that repository file. Used by several files, or so many queries that the repository stops being readable — `*.constants.ts` if the query is a plain string literal. SQL built through a tagged template (e.g. Prisma's `sql\`\``) or any other computed expression does not belong in `*.constants.ts` (the lint rule `kit/constants-only` allows only pure data there): export it as a named constant from `*.helpers.ts` instead.
- **The name is local until there is a second consumer.** A constant lives as a `const` at the top of the file that uses it. Move it to `*.constants.ts` only when a second file needs it (`rules/base/file-structure.md`). Do not create a constants file for a single use.
- **Error texts:** with custom error classes, the message lives inside the class or its factory (`*.errors.ts`, see `rules/base/file-structure.md`). Do not create a file that holds only message strings.

## Comments: A Hack Signal

A comment you are about to write in code is most often a hack being papered over: the code stopped explaining itself because its name, type, order or shape is wrong. Do not write it. Stop, name the hack the comment would cover (a cast, `as any`, a hand-ordered call, a special case, a bypass of an API), and ask the user one focused question: how to remove the cause instead — rename, tighten the type, extract a function, fix the ordering, change the interface. A comment you already wrote gets the same treatment: remove it and raise its cause.

A comment stays allowed where it is not camouflage:

- It is part of an external contract a tool reads: JSDoc over DTO fields for Swagger's `introspectComments` (`rules/nestjs/swagger.md`), a license header.
- It is in test code and explains why the expectation is what it is (a regression case is not self-evident).
- It is the sanctioned `// TODO: <the limit>, <when to upgrade>` for a shortcut whose limit the user accepted (`rules/base/minimal-change.md`).

Linter and type suppressions (`eslint-disable`, `@ts-expect-error`, `@ts-ignore`) are not exempt — they are hacks by definition and go through the same stop-and-ask. The only exception is `kit/max-params` on a signature dictated by a framework or library, exactly as `rules/base/class-structure.md` describes.

Outside the first case, never add JSDoc blocks (`/** ... */`): a comment is not a substitute for readable code.

## Documentation Language

- Rules and skill instructions are written in English.
- Every markdown artifact produced by `superpowers:brainstorming`, `superpowers:writing-plans`, or `roadmap` (design specs, implementation plans, roadmaps, and any step-level doc nested under them) is written entirely in Russian — headings, body text, and task descriptions alike, whatever language the user typed their request in. Code blocks, identifiers, file paths, and technical terms inside these docs stay in their original form. The only carve-out is machine-parsed plan markup (`### Task N:` headings, `- [ ]` checkboxes, `Step N` / `Files:` / `Interfaces:` / `Global Constraints` labels), which stays English — see `rules/skills/writing-plans.md` → "Exceptions: keep in English".
- Other reader-facing docs (`README`, `docs/`, other specs/design docs) are also written in Russian.
- Trigger phrases remain in their original input language, with an English duplicate when needed for matching (for example, «давай подумаем» / “let's think about this”).
