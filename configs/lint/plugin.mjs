import maxParams from './rules/max-params.mjs';
import constants from './rules/constants.mjs';
import cron from './rules/cron.mjs';
import objectIntersection from './rules/object-intersection.mjs';
import { signalIo, externalFiles } from './rules/angular.mjs';

export default { rules: { 'max-params': maxParams, 'constants-only': constants, 'no-object-intersection': objectIntersection, 'no-raw-cron': cron, 'signal-io': signalIo, 'external-component-files': externalFiles } };
