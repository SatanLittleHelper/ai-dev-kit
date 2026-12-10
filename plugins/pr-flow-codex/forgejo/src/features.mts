import { isObject, readDevConventions } from './devconv.mts'
import type { ConfigReader } from './devconv.mts'

// TODO(remove-flag): features.forgejoPrReview — убрать флаг после отладки
// Включает фичу только явное булево `true`; всё остальное, включая нечитаемый конфиг, — выключено.
export function isFeatureOn(read: ConfigReader): boolean {
  const features = readDevConventions(read).features
  return isObject(features) && features.forgejoPrReview === true
}
