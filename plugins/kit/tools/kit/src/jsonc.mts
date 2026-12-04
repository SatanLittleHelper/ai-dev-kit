export function stripJsonc(text: string): string {
  let out = ''
  let inStr = false, inLine = false, inBlock = false
  // M6: хвостовая запятая удаляется ТОЛЬКО после завершённого элемента. `expectValue` — позиция,
  // в которой значения ещё нет (сразу после `[`, `{`, `,`, `:`); на такой позиции запятая
  // ОСТАЁТСЯ и ломает JSON.parse: битый артефакт (`{"skills":[,]}`) обязан дать код 2,
  // а не тихую пустую проекцию.
  let expectValue = true
  const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\r' || c === '\n'
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1]
    if (inLine) { if (c === '\n') { inLine = false; out += c } continue }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; out += ' ' } continue } // один пробел-граница: `tr/*x*/ue` → `tr ue` (битый JSON, код 2), а не склейка в `true`
    if (inStr) { out += c; if (c === '\\') { out += n ?? ''; i++ } else if (c === '"') { inStr = false; expectValue = false } continue }
    if (c === '"') { inStr = true; out += c; continue }
    if (c === '/' && n === '/') { inLine = true; i++; continue }
    if (c === '/' && n === '*') { inBlock = true; i++; continue }
    if (c === ',') {
      let j = i + 1
      while (j < text.length) {
        const d = text[j]
        if (isWs(d)) { j++; continue }
        if (d === '/' && text[j + 1] === '/') { j += 2; while (j < text.length && text[j] !== '\n') j++; continue }
        if (d === '/' && text[j + 1] === '*') { const e = text.indexOf('*/', j + 2); j = e < 0 ? text.length : e + 2; continue }
        break
      }
      if ((text[j] === '}' || text[j] === ']') && !expectValue) { i = j - 1; expectValue = true; continue } // убрали хвостовую — следующая запятая уже «без элемента»
      expectValue = true
      out += c
      continue
    }
    if (c === '[' || c === '{' || c === ':') { expectValue = true; out += c; continue }
    if (c === ']' || c === '}') { expectValue = false; out += c; continue }
    if (!isWs(c)) expectValue = false
    out += c
  }
  if (inBlock) throw new Error('незакрытый блоковый комментарий /*')
  return out
}
