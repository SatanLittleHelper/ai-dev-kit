import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';

export function load(root, name) {
  if (!isAbsolute(root)) throw new Error('Укажите абсолютный корень проекта');
  const require = createRequire(join(root, 'package.json'));
  let path;
  try { path = require.resolve(name); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error(`В проекте ${root} отсутствует ${name}; установите: npm install -D ${name}`, { cause: error });
  }
  return require(path);
}
