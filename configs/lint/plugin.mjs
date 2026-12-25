import maxParams from './rules/max-params.mjs';
import constants from './rules/constants.mjs';
import cron from './rules/cron.mjs';
import typesFile from './rules/types-file.mjs';
import reexport from './rules/reexport.mjs';
import manualDate from './rules/manual-date.mjs';
import { templateIndex, maxClassBindings } from './rules/template.mjs';
import objectIntersection from './rules/object-intersection.mjs';
import { signalIo, externalFiles } from './rules/angular.mjs';
import preferSwitch from './rules/prefer-switch.mjs';

export default { rules: { 'max-params': maxParams, 'constants-only': constants, 'no-object-intersection': objectIntersection, 'no-raw-cron': cron, 'signal-io': signalIo, 'external-component-files': externalFiles, 'types-file-only': typesFile, 'no-reexport': reexport, 'no-manual-date': manualDate, 'no-template-index': templateIndex, 'max-class-bindings': maxClassBindings, 'prefer-switch': preferSwitch } };
