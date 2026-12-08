#!/usr/bin/env node
'use strict';
// Хук Claude Code и Codex (PreToolUse): отклоняет Jira-инструменты MCP и направляет агента в CLI кита.
// Регистрируется в настройках проекта (см. install-flow-guard.sh). В OpenCode то же делает mods/jira-guard-opencode.

const { join } = require('node:path');

const cli = join(__dirname, '..', '..', 'plugins', 'kit', 'tools', 'jira', 'cli', 'main.mts');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `Jira MCP не работает. Используй CLI кита: node "${cli}" <команда> ` +
        '(status, get <ключ> --with-description, create, comment, edit, transition). ' +
        'Перед create, comment и edit вызови скилл jira-writer. ' +
        'Если нужной команды в CLI нет, скажи об этом пользователю и не обходи запрет.',
    },
  }),
);
