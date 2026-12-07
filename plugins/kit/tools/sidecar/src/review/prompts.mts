// Промпт-линзы review-петли. Перенесены ДОСЛОВНО из
// skills/doc-review/scripts/doc-review.mjs (FINDING_AND_VERDICT + build*Prompt).
// Тексты — контракт поведения модели, не править формулировки.

// Shared across prompt builders.
export const FINDING_AND_VERDICT = `For each finding, start with a line in exactly this form (the severity word is always one of the English words below, even when the rest of the report is in another language; no parentheses, no translation):
- **Severity**: critical | high | medium | low
- **Location**: section / step / screen (with line numbers if helpful)
- **Issue**: what's wrong
- **Recommendation**: specific fix

Your last message must be the complete report. Never end a message with an announcement of what you are about to read or do next ("I'll read the rest of the plan first"): do the reading with your tools now, then write the report.
End your report with exactly one of these verdict lines on its own line:
  VERDICT: NO_MAJOR_ISSUES   (no critical/high findings left; only nits)
  VERDICT: ISSUES_REMAIN     (at least one critical/high finding)

Be rigorous but honest — don't invent nits to keep iterating.`

export function buildInitialPrompt(docRel: string, focus: string | null, docType: string): string {
  if (docType === 'design') return buildDesignInitialPrompt(docRel, focus)
  if (docType === 'test-plan') return buildTestPlanInitialPrompt(docRel, focus)
  return buildPlanInitialPrompt(docRel, focus)
}

export function buildTestPlanInitialPrompt(docRel: string, focus: string | null): string {
  const focusLine = focus ? `\n**Inputs and focus from the author:** ${focus}\n` : ''
  return `Review the **test plan** at ${docRel}.

A test plan states *what* each test verifies and *why*, as behavior, with no code. It is written from an approved design spec and is later turned into test code and an implementation by a coding agent. You only read; you never edit the plan, the spec or any other file, and you do not judge the implementation design itself.

Read the plan, then the inputs the author names below: the approved design spec it is built from, the project's testing rules (layer table, test-execution policy) and the testing anti-patterns document. If an input is not named, look for it in the repository (the spec next to the plan, \`testing.md\` / \`test-execution-policy.md\` in the project rules) before judging.

Mechanical formatting (case IDs numbering, a "Ловит" line present, placeholders, test code inside the document) is checked by the author before you are called: do not report it unless it breaks one of the points below.

Check the plan against these points:

1. **Spec coverage.** Every requirement and success criterion in the spec has its own \`## R*\` heading with cases, or a line \`Не покрываем: <причина>\`.
2. **Layers.** Each case sits in the right layer per the project's testing rules; there are no cases for excluded layers (components, thin repositories/API clients, pure mappers, Markdown); repositories with query logic have integration cases, not mocked-client unit cases.
3. **Branches.** Every try/catch, null check, early return, upstream error, timeout and non-\`Error\` rejection for which the spec defines behavior has a case. Do not require tests for branches the spec does not define.
4. **Tautology.** Judge from Дано / Когда / Тогда: would the case still pass if the implementation were replaced with \`return mockResult\`? If yes, it is a tautology.
5. **Behavior, not implementation.** A case asserts internals (private methods, call order, logger/console calls, mock call history by index) instead of an observable result.
6. **Anti-patterns** from the testing anti-patterns document: testing mock behavior, test-only methods in production code, mocking without understanding the dependency.

Do not report: missing infrastructure notes (the author checks runners silently and the document has no such section), the absence of a \`Tautology:\` line, mocks not repeated per case (they are stated once per unit group), wording, naming or ordering.

**Severity mapping.** A *major* problem — following the plan as written would give a missing test for spec behavior, a test in the wrong layer, a test for an excluded layer, a tautological test, or a test coupled to implementation — is \`critical\` or \`high\`. Everything else (wording, naming, ordering, style) is \`medium\` or \`low\` and never blocks the verdict. Name the case ID or section in **Location**.
${focusLine}
${FINDING_AND_VERDICT}`
}

export function buildDesignInitialPrompt(docRel: string, focus: string | null): string {
  const focusLine = focus ? `\n**User-supplied focus:** ${focus}\n` : ''
  return `Review the **design doc** at ${docRel}.

A design doc shapes direction — UX, architecture, principles. It is not the place to pin down code-level details. Your job is to pressure-test whether this doc can actually guide the decisions it claims to guide.

Read the doc. Then explore the surrounding project to understand its context — other design docs it sits alongside, product specs and binding rules it leans on, the shape of the codebase it tries to steer. Follow every citation the doc makes; each one is a claim you should verify at the source. Then step back and look at the whole picture.

Watch for the following failure modes — but treat this as a lens, not a checklist. Use your judgment. Explore.

- Internal contradictions (rules ↔ examples, rules ↔ other rules)
- Misquoted or hallucinated cross-references to other docs or rules
- Decisions stated without rationale, or with rationale that doesn't actually support the decision
- Trade-offs left unacknowledged — a design doc that only surfaces upsides becomes a liability when implemented
- Scope boundaries too blurry to apply to a future ask
- Over-specification leaking code-level detail (belongs in a plan), or under-specification too abstract to guide a real decision
- Missing cross-cutting concerns the principles implicitly promise to cover (error/empty states, parity across modalities, concurrency, lifecycle transitions, etc.)
${focusLine}
Do not implement or edit anything.

${FINDING_AND_VERDICT}`
}

export function buildPlanInitialPrompt(docRel: string, focus: string | null): string {
  const focusLine = focus ? `\n**User-supplied focus:** ${focus}\n` : ''
  return `Review the **implementation plan** at ${docRel}.

A plan will be handed to a coding agent to execute. Any ambiguity becomes a decision the agent will make — sometimes wrong. Your job is to pressure-test whether this plan can be executed as written, and whether executing it will produce the right result.

Read the plan. Then explore: the design doc or proposal the plan cites, the conventions / testing / architecture rules the project expects the plan to respect, and — most importantly — the actual source files the plan names. Open the code. Every file path, function, type, method signature, SQL column, config key, or "existing helper" the plan names is a claim; verify it at the source. This is the single most valuable thing you do here; hallucinated or stale references are the most common and most damaging plan defect at execution time.

Watch for the following failure modes — but treat this as a lens, not a checklist. Use your judgment. Explore.

- Claims about the code that don't match reality (the big one)
- Scope drift from the design doc — more, less, or different than what was authorized
- Step ordering that can't actually execute linearly; commit boundaries that leave the tree broken until a later commit
- Testing strategy that doesn't fit project conventions, misses regression impact, or leans on manual verification where automated coverage is feasible
- Conflicts with binding rules the project already commits to (accepted design docs, team conventions, architectural patterns)
- Ambiguity a coding agent would resolve wrong — unnamed routers, "appropriate" logging, "the existing helper" without naming it, wiring described without specifying the wiring
- Missing error paths, edge cases, or failure modes
${focusLine}
Do not implement or edit anything.

${FINDING_AND_VERDICT}`
}

export function buildFollowupPrompt(docRel: string, iterNotes: any[], docType: string): string {
  const lens = docType === 'design'
    ? `This is still a **design doc** — same lens as iter 1 (coherence, cross-doc integrity, trade-offs, scope). Don't drift into exhaustive code review.`
    : docType === 'test-plan'
    ? `This is still a **test plan** — same six checks and severity mapping as iter 1 (spec coverage, layers, branches, tautology, behavior not implementation, anti-patterns). From this round on you only **verify the fixes**: for each previous critical/high finding confirm it is fixed or say it is not; a finding the author rejected with a reason is accepted unless the reason is factually wrong (contradicts the spec, the testing rules or the case text) — then repeat it and say exactly which fact it contradicts; disagreeing on taste is not a reason. A **new** critical/high finding is allowed only on text that changed since the last round; text that did not change and was not reported before is accepted.`
    : `This is still an **implementation plan** — same lens as iter 1. Claim accuracy against the actual code remains the primary thing; re-verify newly introduced code references at the source.`

  const lastNote = iterNotes.length > 0 ? iterNotes[iterNotes.length - 1] : null
  const noChangesThisRound = lastNote && lastNote.no_changes
  const notesBlock = docType === 'test-plan' && lastNote?.note
    ? `\n**The author's notes on the last round** (what was fixed, and which findings were rejected and why):\n${lastNote.note}\n`
    : ''

  if (noChangesThisRound) {
    return `No revisions were made this round — prior findings were nits or rejected.

${lens}
${notesBlock}
Re-read the current doc at ${docRel} with fresh eyes. Decide whether anything you flagged previously still deserves critical/high severity, or whether the doc is genuinely ready. Don't invent nits to keep the loop going.

${FINDING_AND_VERDICT}`
  }

  return `The doc was revised based on your prior findings. You already have the previous version of ${docRel} in your context from the last round — re-read the current file fresh and let your own memory provide the diff.

${lens}
${notesBlock}
1. Re-read the current full doc at ${docRel}.
2. Compare against what you reviewed last round (already in your context). Identify what changed.
3. For each changed section, re-verify any new claims fresh — especially file paths, function names, signatures, and any other concrete references the revision introduced.

Focus on: whether revisions actually addressed prior findings, NEW problems introduced by the fixes (regressions are real), and anything you missed last round.

${FINDING_AND_VERDICT}`
}

// Субагент хоста не продолжает сессию, поэтому каждое задание самодостаточно.
export function buildSubagentPrompt(docRel: string, focus: string | null, docType: string, iterNotes: any[], previousReport: string | null, previousDoc: string | null): string {
  const initial = buildInitialPrompt(docRel, focus, docType)
  if (!previousReport) return initial
  const newFindings = docType === 'test-plan'
    ? `The version reviewed then is saved at ${previousDoc}. A new critical/high finding is allowed only on text that differs from that version.`
    : 'Report a new critical/high finding only for a real defect of the current text.'
  return `${initial}

## Follow-up round

This document was reviewed before, and you have not seen the earlier rounds. Read the previous report first: ${previousReport}
The author's notes on that round: ${iterNotes.at(-1)?.note ?? '(none recorded)'}

Verify that each previous critical/high finding is fixed. A finding the author rejected with a reason stays closed unless the reason is factually wrong. ${newFindings} End with the verdict line described above.`
}
