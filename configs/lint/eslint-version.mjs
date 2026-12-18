// Единственный источник правды о совместимости наборов кита с версией ESLint:
// его спрашивают и наборы при загрузке (typescript.mjs), и шаг `kit update` (lint-configs) перед записью конфигов.
// Смысл проверки — наличие flat-config (ESLint 9+); верхняя граница — мажоры, которые поддерживают
// peer-зависимости типового пакета наборов (typescript-eslint).
export const SUPPORTED_ESLINT_MAJORS = [9, 10]
export const supportedEslintLabel = SUPPORTED_ESLINT_MAJORS.join('–')
export const installEslintHint = `npm install -D eslint@${SUPPORTED_ESLINT_MAJORS.at(-1)}`
export function isSupportedEslint(version) {
  return SUPPORTED_ESLINT_MAJORS.includes(Number.parseInt(version, 10))
}
export function checkEslintVersion(root, version) {
  if (!isSupportedEslint(version)) {
    throw new Error(`В проекте ${root} установлен ESLint ${version}; наборы кита поддерживают ${supportedEslintLabel}; установите: ${installEslintHint}`)
  }
}
