export interface Overlap { steps: [string, string]; path: string }

const trimSlashes = (path: string): string => path.replace(/\/+$/, '')
const contains = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(`${outer}/`)

export function findOverlaps(entries: { id: string; touches: string[] }[]): Overlap[] {
  const overlaps: Overlap[] = []
  entries.forEach((first, index) => {
    for (const second of entries.slice(index + 1)) {
      for (const a of first.touches.map(trimSlashes)) {
        for (const b of second.touches.map(trimSlashes)) {
          if (contains(a, b)) overlaps.push({ steps: [first.id, second.id], path: b })
          else if (contains(b, a)) overlaps.push({ steps: [first.id, second.id], path: a })
        }
      }
    }
  })
  return overlaps
}
