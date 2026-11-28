// Command line entry of `npm run doctor` (the logic is in server/doctor.js).
// Options: --json prints the raw results instead of the readable report.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runChecks, formatReport, exitCodeOf } from '../server/doctor.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

const results = await runChecks({ rootDir });
console.log(process.argv.includes('--json') ? JSON.stringify(results, null, 2) : formatReport(results, { version }));
process.exitCode = exitCodeOf(results);
