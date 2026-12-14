import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ANGULAR, NESTJS, REG, baseEntries, readJson, write, writeRegistry } from './fixtures.mts'
import { schemaCase } from './support.mts'

const setComponents = (root: string, fn: (c: any[]) => any[]) => {
  const doc = readJson(root, REG)
  write(root, REG, JSON.stringify({ ...doc, components: fn(doc.components) }))
}
const rewrite = (root: string) => writeRegistry(root, baseEntries())
const replaceEntry = (root: string, id: string, mutate: (e: any) => any) => setComponents(root, cs => cs.map(e => e.id === id ? mutate(e) : e))

schemaCase('U18 дубликат id останавливает секции', r => setComponents(r, cs => [...cs, structuredClone(cs[0])]), rewrite, { re: /дубликат/, count: 1 })
schemaCase('U19 отсутствующий version', r => write(r, REG, JSON.stringify({ components: baseEntries() })), rewrite, { re: /version/ })
schemaCase('U20 components не массив', r => write(r, REG, JSON.stringify({ version: 1, components: { x: 1 } })), rewrite, { re: /components/ })
schemaCase('U21 недопустимый kind', r => setComponents(r, cs => [...cs, { id: 'widget-thing', kind: 'widget', source: './mods/widget' }]), rewrite, { re: /kind/, count: 1 })
schemaCase('U22 id вне конвенции (пробел; tool без префикса)', r => setComponents(r, cs => [
  ...cs.filter(e => e.id !== 'tool:flow'),
  { id: 'flow', kind: 'tool', source: './plugins/kit/tools/flow' },
  { id: 'My Skill', kind: 'skill', source: './plugins/kit/skills/my skill' },
]), rewrite, { all: [/«flow»/, /«My Skill»/, /id вне конвенции/], count: 2 })
schemaCase('U23 локальный source у внешнего класса', r => replaceEntry(r, 'angular-best-practices', e => ({ ...e, source: './local/path' })), rewrite, { re: /source/, count: 1 })
schemaCase('U24 объектный source у локального класса', r => replaceEntry(r, 'kit', e => ({ ...e, source: { ...ANGULAR } })), rewrite, { re: /source/, count: 1 })
schemaCase('U25 url+sha у external-tool', r => replaceEntry(r, 'superpowers', () => ({ id: 'superpowers', kind: 'external-tool', source: { ...NESTJS } })), rewrite, { re: /source внешнего инструмента/, count: 1 })
schemaCase('U26 неизвестный ключ delivery', r => replaceEntry(r, 'kit', e => ({ ...e, delivery: { ...(e.delivery ?? {}), cursor: false } })), rewrite, { re: /неизвестный канал/, count: 1 })
schemaCase('U27 некорректное значение delivery', r => {
  replaceEntry(r, 'kit', e => ({ ...e, delivery: { opencode: 'skills' } }))
  for (const id of ['superpowers', 'angular-best-practices']) {
    replaceEntry(r, id, e => ({ ...e, delivery: { opencode: { source: './plugins/kit' } } }))
  }
}, rewrite, {
  all: [/значение delivery/, /«superpowers».*source.*delivery\.opencode/, /«angular-best-practices».*source.*delivery\.opencode/],
  count: 3,
})
schemaCase('U28 имя агента в description', r => replaceEntry(r, 'kit', e => ({ ...e, description: 'скиллы для OpenCode и не только' })), rewrite, { re: /description/, count: 1 })
schemaCase('U29 имя агента в title', r => replaceEntry(r, 'pr-flow-opencode', e => ({ ...e, title: 'Поток Codex в имени' })), rewrite, { re: /title/, count: 1 })
schemaCase('U30 битый JSON реестра', r => write(r, REG, '{ components: ['), rewrite, { re: /не разбирается/ })
schemaCase('U31 ошибка чтения: каталог вместо файла', r => { rmSync(join(r, REG)); mkdirSync(join(r, REG)) }, r => { rmSync(join(r, REG), { recursive: true }); rewrite(r) }, { re: /каталог/ })
schemaCase('U32 отсутствие реестра', r => rmSync(join(r, REG)), rewrite, { re: /не найден/ })
