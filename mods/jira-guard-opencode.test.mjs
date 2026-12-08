import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard } from './jira-guard-opencode/hooks.ts';

test('J2: плагин OpenCode отклоняет Jira-инструменты и называет CLI кита', () => {
  for (const tool of ['mcp-atlassian_jira_get_issue', 'atlassian_jira_search']) {
    assert.throws(() => guard({ tool }, '/kit'), /\/kit\/plugins\/kit\/tools\/jira\/cli\/main\.mts/);
  }
});

test('J3: плагин OpenCode не трогает остальные инструменты', () => {
  for (const tool of ['shell', 'mcp-atlassian_confluence_get_page', 'read']) guard({ tool }, '/kit');
});
