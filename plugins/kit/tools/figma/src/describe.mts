export interface Described { id: string; name?: string; type: string; children?: Described[]; [key: string]: unknown }
export interface Unsupported { id: string; reason: string }
export interface Description { node: Described; fonts: string[]; unsupported: Unsupported[] }

const TYPES = new Set(['CANVAS', 'FRAME', 'GROUP', 'SECTION', 'RECTANGLE', 'TEXT', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET', 'VECTOR', 'BOOLEAN_OPERATION', 'ELLIPSE', 'LINE', 'STAR', 'REGULAR_POLYGON'])
const EFFECTS = new Set(['DROP_SHADOW', 'INNER_SHADOW', 'LAYER_BLUR', 'BACKGROUND_BLUR'])
// Свойства отрезка текста, которые попадают в описание; об остальных сообщаем.
const SEGMENT = new Set(['fontFamily', 'fontPostScriptName', 'fontStyle', 'fontWeight', 'italic', 'fontSize', 'fills', 'textDecoration', 'hyperlink', 'lineHeightPx', 'lineHeightPercent', 'lineHeightPercentFontSize', 'lineHeightUnit', 'letterSpacing', 'textCase', 'paragraphSpacing', 'inheritFillStyleId'])
const ALIGN: Record<string, string> = { MIN: 'start', CENTER: 'center', MAX: 'end', SPACE_BETWEEN: 'space-between', BASELINE: 'baseline' }

const round = (value: number): number => Math.round(value * 100) / 100
const compact = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T

function hex(color: { r: number; g: number; b: number; a?: number }, opacity = 1): string {
  const alpha = (color.a ?? 1) * opacity
  const channels = [color.r, color.g, color.b, ...(alpha < 1 ? [alpha] : [])]
  return `#${channels.map(value => Math.round(value * 255).toString(16).padStart(2, '0')).join('')}`
}

function paints(list: any[] | undefined, style: string | undefined, report: (reason: string) => void): object[] | undefined {
  const result = (list ?? []).filter(paint => paint.visible !== false).map(paint => {
    if (paint.type === 'SOLID') return compact({ color: hex(paint.color, paint.opacity), style })
    if (paint.type === 'IMAGE') return { image: paint.imageRef ?? '' }
    if (paint.type?.startsWith('GRADIENT_')) {
      return compact({
        gradient: paint.type.slice(9).toLowerCase(),
        stops: (paint.gradientStops ?? []).map((stop: any) => [hex(stop.color, paint.opacity), round(stop.position)]),
        // начало, конец и ширина градиента в долях узла
        handles: paint.gradientHandlePositions?.map((point: any) => [round(point.x), round(point.y)]),
        style,
      })
    }
    report(`заливка ${paint.type}`)
    return { unknown: paint.type }
  })
  return result.length ? result : undefined
}

const font = (style: any): string | undefined => style?.fontFamily && `${style.fontFamily} ${style.fontStyle ?? style.fontWeight ?? ''}`.trim()

export function describe(root: any, styles: Record<string, { name: string }>): Description {
  const fonts = new Set<string>()
  const unsupported: Unsupported[] = []

  const walk = (node: any, origin: { x: number; y: number } | undefined): Described => {
    const report = (reason: string) => unsupported.push({ id: node.id, reason })
    const styleName = (...keys: string[]) => keys.map(key => styles[node.styles?.[key]]?.name).find(Boolean)
    if (!TYPES.has(node.type)) report(`тип ${node.type}`)
    if (node.isMask) report('маска')
    if (node.blendMode && !['NORMAL', 'PASS_THROUGH'].includes(node.blendMode)) report(`режим наложения ${node.blendMode}`)
    if (Math.abs(node.rotation ?? 0) > 0.001) report('поворот')

    const effects = (node.effects ?? []).filter((effect: any) => effect.visible !== false).flatMap((effect: any) => {
      if (!EFFECTS.has(effect.type)) { report(`эффект ${effect.type}`); return [] }
      return [compact({ type: effect.type.toLowerCase().replace('_', '-'), x: effect.offset?.x, y: effect.offset?.y,
        blur: effect.radius, spread: effect.spread || undefined, color: effect.color && hex(effect.color), style: styleName('effect') })]
    })

    let text: object | undefined
    if (node.type === 'TEXT') {
      const base = node.style ?? {}
      const main = font(base)
      if (main) fonts.add(main)
      const marks: number[] = node.characterStyleOverrides ?? []
      let segments: object[] | undefined
      if (marks.some(Boolean)) {
        const groups: { id: number; content: string }[] = []
        let index = 0 // Figma считает в единицах UTF-16: эмодзи занимает две
        for (const char of String(node.characters ?? '')) {
          const id = marks[index] ?? 0
          if (groups.at(-1)?.id === id) groups.at(-1)!.content += char
          else groups.push({ id, content: char })
          index += char.length
        }
        segments = groups.map(({ id, content }) => {
          const own = node.styleOverrideTable?.[id] ?? {}
          const segmentFont = id ? font({ ...base, ...own }) : main
          if (segmentFont) fonts.add(segmentFont)
          const other = Object.keys(own).filter(key => !SEGMENT.has(key))
          if (other.length) report(`оформление отрезка текста: ${other.join(', ')}`)
          const solid = own.fills?.length === 1 && own.fills[0].type === 'SOLID' ? own.fills[0] : undefined
          return compact({ content, font: segmentFont === main ? undefined : segmentFont,
            size: own.fontSize, color: solid && hex(solid.color, solid.opacity),
            fills: solid ? undefined : paints(own.fills, undefined, report),
            lineHeight: own.lineHeightPx && round(own.lineHeightPx), letterSpacing: own.letterSpacing,
            paragraphSpacing: own.paragraphSpacing, case: own.textCase?.toLowerCase(), decoration: own.textDecoration?.toLowerCase(),
            link: own.hyperlink ? true : undefined })
        })
      }
      text = compact({
        content: node.characters, font: main, size: base.fontSize,
        lineHeight: base.lineHeightPx && round(base.lineHeightPx),
        letterSpacing: base.letterSpacing || undefined,
        paragraphSpacing: base.paragraphSpacing || undefined,
        align: base.textAlignHorizontal && base.textAlignHorizontal !== 'LEFT' ? base.textAlignHorizontal.toLowerCase() : undefined,
        case: base.textCase?.toLowerCase(), decoration: base.textDecoration?.toLowerCase(),
        style: styleName('text'), segments,
      })
    }

    const box = node.absoluteBoundingBox
    const layout = node.layoutMode === 'HORIZONTAL' || node.layoutMode === 'VERTICAL' ? compact({
      direction: node.layoutMode === 'HORIZONTAL' ? 'row' : 'column',
      gap: node.itemSpacing ?? 0,
      crossGap: node.counterAxisSpacing || undefined,
      wrap: node.layoutWrap === 'WRAP' || undefined,
      padding: [node.paddingTop ?? 0, node.paddingRight ?? 0, node.paddingBottom ?? 0, node.paddingLeft ?? 0],
      justify: ALIGN[node.primaryAxisAlignItems ?? 'MIN'],
      align: ALIGN[node.counterAxisAlignItems ?? 'MIN'],
    }) : undefined
    if (node.layoutMode === 'GRID') report('сеточный авто-лейаут')

    const strokes = paints(node.strokes, styleName('stroke', 'strokes'), report)
    const sides = node.individualStrokeWeights
    const corners: number[] | undefined = node.rectangleCornerRadii
    const shown = (node.children ?? []).filter((item: any) => item.visible !== false).map((item: any) => walk(item, box))

    return compact({
      id: node.id, name: node.name, type: node.type,
      x: box && origin ? round(box.x - origin.x) : undefined,
      y: box && origin ? round(box.y - origin.y) : undefined,
      width: box && round(box.width), height: box && round(box.height),
      sizing: node.layoutSizingHorizontal && [node.layoutSizingHorizontal.toLowerCase(), node.layoutSizingVertical?.toLowerCase()],
      minWidth: node.minWidth, maxWidth: node.maxWidth, minHeight: node.minHeight, maxHeight: node.maxHeight,
      layout,
      grow: node.layoutGrow || undefined,
      alignSelf: node.layoutAlign === 'STRETCH' ? 'stretch' : undefined,
      absolute: node.layoutPositioning === 'ABSOLUTE' || undefined,
      clip: node.clipsContent || undefined,
      fills: paints(node.fills, styleName('fill', 'fills'), report),
      strokes,
      strokeWidth: strokes && (sides ? [sides.top, sides.right, sides.bottom, sides.left] : node.strokeWeight),
      radius: corners ? (corners.every(value => value === corners[0]) ? corners[0] || undefined : corners) : node.cornerRadius || undefined,
      effects: effects.length ? effects : undefined,
      opacity: node.opacity !== undefined && node.opacity < 1 ? round(node.opacity) : undefined,
      text,
      children: shown.length ? shown : undefined,
    })
  }

  const node = walk(root, undefined)
  return { node, fonts: [...fonts].sort(), unsupported }
}
