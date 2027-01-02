/**
 * Run from a package after its build. The packages are `"type": "module"`, but
 * `dist/` holds the CommonJS build the server loads, so Node needs telling.
 */
import { writeFileSync } from 'node:fs';

writeFileSync('dist/package.json', '{ "type": "commonjs" }\n');
