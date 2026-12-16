# Verification Before Completion

**Required sub-skill:** invoke `superpowers:verification-before-completion` when claiming work is complete, fixed, or passing.

- Do not claim "tests pass" without fresh evidence: the basis is only the red/green runs actually performed on the current working tree during TDD (`rules/base/test-execution-policy.md`).
- No extra test runs are made to substantiate a completion claim: the full suite, whole e2e, build and lint are verified by the project's pre-push hook and the PR-stage CI, not by the agent. The native skill's "run the test command before the claim" step does not extend to the full set.
- Report explicitly: what was run in the loop and with what result, what was left to pre-push/CI, and remaining risks. State every failed or skipped run and why. Also state what was deliberately left out (options dropped at step 1 of `rules/base/minimal-change.md`).
