import { checkSmokeTags, readSmokeConfig } from '../src/check.mts'

const cwd = process.cwd()
const config = readSmokeConfig(cwd)

if (config) {
  const { unmatched, untagged } = checkSmokeTags(cwd, config)

  if (unmatched.length > 0) {
    process.stdout.write(`testing.smoke.specs не нашёл файлов: ${unmatched.join(', ')}\n`)
    process.exitCode = 3
  }

  if (untagged.length > 0) {
    process.stdout.write(`Нет ни одного теста с тегом @smoke:\n${untagged.join('\n')}\n`)
    process.exitCode = 3
  }
}
