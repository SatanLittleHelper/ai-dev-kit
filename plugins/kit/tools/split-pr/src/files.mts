export interface Files { logic: string[]; assets: string[] }
export interface Entry { path: string; from?: string }

const ASSET = /\.(md|mdx|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|po|pot)$/i
const ASSET_NAME = /(^|\/)(README|CHANGELOG)(\.(txt|rst))?$/i

export const isAsset = (path: string): boolean => ASSET.test(path) || ASSET_NAME.test(path)

export const splitKinds = (paths: string[]): Files => ({
  logic: paths.filter(path => !isAsset(path)),
  assets: paths.filter(isAsset),
})

export function parseNameStatus(raw: string): Entry[] {
  const fields = raw.split('\0')
  const entries: Entry[] = []
  for (let i = 0; i < fields.length - 1; i += 1) {
    const status = fields[i]
    if (status.startsWith('R')) {
      entries.push({ from: fields[i + 1], path: fields[i + 2] })
      i += 2
    } else {
      entries.push({ path: fields[i + 1] })
      i += 1
    }
  }
  return entries
}
