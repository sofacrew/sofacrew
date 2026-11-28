#!/usr/bin/env node
// Generates THIRD_PARTY_NOTICES.md from package-lock.json (production dependencies only).
//
//   node tools/third-party-notices.js          write the file
//   node tools/third-party-notices.js --check  exit 1 if the committed file is out of date
//
// The package table is generated; the notes about components that deserve a closer look
// (copyleft licences, bundled fonts, external programs) are written by hand below and
// checked by Tests/thirdPartyNotices.test.js: a new GPL/LGPL dependency fails the test until
// somebody has read its licence and mentioned it here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const NOTICES_FILE = path.join(root, 'THIRD_PARTY_NOTICES.md');

// Production packages of a lockfile (v2/v3): { name, version, license }, sorted by name.
// A package listed twice (a nested copy of another version) appears once per version.
export function collectProductionPackages(lock, readLicense = () => null) {
  const rows = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key || entry.dev || entry.devOptional) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const license = entry.license ?? readLicense(key) ?? 'UNKNOWN';
    rows.push({ name, version: entry.version, license: typeof license === 'string' ? license : JSON.stringify(license) });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

// Packages whose licence is a copyleft one: they must be discussed in the notes below.
export const isCopyleft = (license) => /\bL?GPL\b|\bAGPL\b|GPL-\d/.test(license);

const NOTES = `## Components that deserve a note

**Sofacrew's own code is MIT.** It uses the components below as separate packages, unmodified, through their public interfaces. Nothing from them is copied into this repository: they are installed from npm (\`npm install\`, or \`npm ci\` in the Docker build) and, for the browser parts, served as they are from \`node_modules\`.

### JASSUB (subtitle rendering in the browser)

- Package: \`jassub\`. Licence field: \`LGPL-2.1-or-later AND (FTL OR GPL-2.0-or-later) AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0\`. Source: <https://github.com/ThaUnknown/jassub>.
- It bundles libass and its dependencies (FreeType, HarfBuzz, FriBidi, ...) compiled to WebAssembly. The licence details of these parts are in the \`COPYRIGHT\` file that ships with the package; Sofacrew serves it, unchanged, at \`/vendor/jassub/COPYRIGHT\`.
- The LGPL parts are replaceable: JASSUB is a separate npm package, so you can install another version of it, or your own build, in its place.

### rvfc-polyfill (GPL-3.0)

- Package: \`rvfc-polyfill\`, a dependency of JASSUB. Licence: **GPL-3.0**. Source: <https://github.com/ThaUnknown/rvfc-polyfill>.
- Its code is included in the \`jassub.umd.js\` file that Sofacrew serves to every viewer's browser (\`/vendor/jassub/jassub.umd.js\`), next to Sofacrew's own scripts.
- What this means: Sofacrew's files stay MIT, and MIT is compatible with the GPL. But the combination that runs in a viewer's browser contains GPL-3.0 code. If you redistribute a bundle that includes it (for example a Docker image holding \`node_modules\`), you must meet the GPL-3.0 terms for that bundle: keep the notices and make the corresponding source available (all of it is public, at the addresses above and in this repository). Running Sofacrew for yourself and your friends needs nothing more than keeping this file with it.

### hls.js (HLS playback in the browser)

- Package: \`hls.js\`. Licence: Apache-2.0. Source: <https://github.com/video-dev/hls.js>. Served unmodified at \`/vendor/hlsjs/\`.

### IBM Plex fonts

- Packages: \`@fontsource/ibm-plex-sans\` and \`@fontsource/ibm-plex-mono\` (the IBM Plex typefaces, by IBM). Licence: SIL Open Font License 1.1 (<https://openfontlicense.org>). The font files are served by Sofacrew itself, unmodified, so that no page loads fonts from another site.

## Programs Sofacrew runs but does not include

- **ffmpeg and ffprobe**: not included and not modified; Sofacrew runs the copy installed on your machine. Their licence (LGPL 2.1+ or GPL 2+, depending on how your build was configured) applies to that copy. The Docker image installs Debian's \`ffmpeg\` package at build time.
- **Caddy** (optional, \`docker compose --profile public\`): the official \`caddy\` image is pulled by Docker, not included here. Licence: Apache-2.0.
- **Node.js**: the runtime. Licence: MIT and others, see <https://github.com/nodejs/node/blob/main/LICENSE>.
`;

// The table has one row per package name and licence, without versions: the exact versions
// live in package-lock.json. Listing them here made this file (and its test) change at every
// patch update, so every automatic dependency update failed the CI for no real reason. What
// the file must still catch is what matters for licences: a package that appears or
// disappears, and a licence that changes.
export function renderNotices(packages) {
  const rows = [...new Map(packages.map((p) => [`${p.name}\u0000${p.license}`, p])).values()];
  const counts = new Map();
  for (const p of rows) counts.set(p.license, (counts.get(p.license) ?? 0) + 1);
  const summary = [...counts.entries()].sort((a, b) => b[1] - a[1])
    .map(([license, n]) => `- ${n} × ${license}`).join('\n');
  const table = rows.map((p) => `| ${p.name} | ${p.license} |`).join('\n');
  return `# Third-party notices

Sofacrew is released under the MIT licence (see [LICENSE](LICENSE)). It relies on the open-source packages listed here. This file is generated by \`npm run notices\` from \`package-lock.json\` (production dependencies only: the test tools are never part of a running Sofacrew), and a test fails when it is out of date.

${NOTES}
## Production dependencies

${rows.length} packages (direct and indirect). The exact versions are in \`package-lock.json\`.

${summary}

| Package | Licence |
|---|---|
${table}
`;
}

function main() {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const readLicense = (key) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, key, 'package.json'), 'utf8')).license ?? null;
    } catch {
      return null;
    }
  };
  const text = renderNotices(collectProductionPackages(lock, readLicense));
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(NOTICES_FILE) ? fs.readFileSync(NOTICES_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
      console.error('THIRD_PARTY_NOTICES.md is out of date: run "npm run notices".');
      process.exit(1);
    }
    console.log('THIRD_PARTY_NOTICES.md is up to date.');
    return;
  }
  fs.writeFileSync(NOTICES_FILE, text);
  console.log(`Wrote ${path.relative(root, NOTICES_FILE)} (${text.split('\n').length} lines).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
