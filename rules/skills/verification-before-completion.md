# Verification Before Completion

**Required sub-skill:** invoke `superpowers:verification-before-completion` when claiming work is complete, fixed, or passing.

- Do not claim "tests pass" without fresh evidence: the basis is only the red/green runs actually performed on the current working tree during TDD (`rules/base/test-execution-policy.md`).
- No extra test runs are made to substantiate a completion claim: the full suite, whole e2e, build and lint are run by the project's PR-stage CI, not by the agent. The native skill's "run the test command before the claim" step does not extend to the full set.
- Before the final report read the CI configuration in the repository and report separately: what was run in the loop and with what result; what CI runs on a PR — only what the configuration you read shows; what is not confirmed (checks missing from it, or everything when CI is external or the configuration cannot be parsed). A missing check neither blocks the PR nor makes you run the full set: name it and offer to add it to CI. State every failed or skipped run and why, remaining risks, and what was deliberately left out (options dropped at step 1 of `rules/base/minimal-change.md`). Examples:
  - «CI на PR: тесты. Не подтверждено: lint — в конфигурации CI его нет, предлагаю добавить»;
  - «Состав CI не подтверждён (внешний CI: Jenkins: job app-pr): сборка, lint и тесты целиком не проверялись».
