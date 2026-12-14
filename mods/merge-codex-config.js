#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

function pluginsOf(config) {
  const { plugins = {} } = config;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins) || plugins instanceof Date) {
    throw new Error('plugins должен быть таблицей TOML');
  }
  return plugins;
}

async function main() {
  const [, , file, ...ids] = process.argv;
  if (!file || ids.length === 0) {
    throw new Error('Usage: merge-codex-config.js <config.toml> <plugin@marketplace>...');
  }
  const { parse } = await import('../plugins/kit/tools/kit/src/vendor/smol-toml/dist/index.js');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const config = parse(current);
  const plugins = pluginsOf(config);
  const added = [...new Set(ids)].filter(id => !Object.hasOwn(plugins, id));
  if (added.length === 0) {
    console.log(`-- plugins already configured in ${file}, skipping`);
    return;
  }
  const entries = added.map(id => `[plugins.${JSON.stringify(id)}]\nenabled = true\n`);
  const prefix = current ? `${current.trimEnd()}\n\n` : '';
  const text = prefix + entries.join('\n');
  const expected = { ...config, plugins: { ...plugins, ...Object.fromEntries(added.map(id => [id, { enabled: true }])) } };
  if (!isDeepStrictEqual(parse(text), expected)) {
    throw new Error('добавление плагинов изменяет существующие настройки');
  }
  fs.writeFileSync(file, text);
  console.log(`-- enabled ${added.join(', ')} in ${file}`);
}

main().catch(error => {
  console.error(`Настройка плагинов Codex: ${error.message}`);
  process.exitCode = 1;
});
