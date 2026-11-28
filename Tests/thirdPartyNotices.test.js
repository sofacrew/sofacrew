import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectProductionPackages, renderNotices, isCopyleft, NOTICES_FILE,
} from '../tools/third-party-notices.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

describe('collectProductionPackages', () => {
  const fixture = {
    packages: {
      '': { name: 'app' },
      'node_modules/zeta': { version: '1.0.0', license: 'MIT' },
      'node_modules/alpha': { version: '2.0.0', license: 'ISC' },
      'node_modules/alpha/node_modules/beta': { version: '0.1.0', license: 'MIT' },
      'node_modules/testtool': { version: '9.0.0', license: 'MIT', dev: true },
      'node_modules/optionaltool': { version: '9.0.0', license: 'MIT', devOptional: true },
      'node_modules/nolicense': { version: '3.0.0' },
    },
  };

  it('keeps production packages only, sorted, with the nested ones named by their own name', () => {
    expect(collectProductionPackages(fixture, () => 'BSD-3-Clause').map((p) => `${p.name}@${p.version} ${p.license}`)).toEqual([
      'alpha@2.0.0 ISC',
      'beta@0.1.0 MIT',
      'nolicense@3.0.0 BSD-3-Clause',
      'zeta@1.0.0 MIT',
    ]);
  });

  it('says UNKNOWN rather than guessing a licence', () => {
    expect(collectProductionPackages(fixture).find((p) => p.name === 'nolicense').license).toBe('UNKNOWN');
  });
});

describe('isCopyleft', () => {
  it('spots GPL, LGPL and AGPL, also inside an SPDX expression, and nothing else', () => {
    for (const license of ['GPL-3.0', 'LGPL-2.1-or-later AND MIT', 'MIT OR GPL-2.0-or-later', 'AGPL-3.0-only']) expect(isCopyleft(license)).toBe(true);
    for (const license of ['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', 'OFL-1.1']) expect(isCopyleft(license)).toBe(false);
  });
});

// The file must not change when a dependency only changes version (every automatic update would
// then fail the CI), but it must change for what matters for licences.
describe('renderNotices', () => {
  const base = [
    { name: 'alpha', version: '1.0.0', license: 'MIT' },
    { name: 'beta', version: '2.3.4', license: 'ISC' },
  ];

  it('does not depend on the versions', () => {
    const bumped = base.map((p) => ({ ...p, version: '9.9.9' }));
    expect(renderNotices(bumped)).toBe(renderNotices(base));
    expect(renderNotices(base)).not.toContain('1.0.0');
  });

  it('changes when a package appears or disappears', () => {
    const more = [...base, { name: 'gamma', version: '1.0.0', license: 'MIT' }];
    expect(renderNotices(more)).not.toBe(renderNotices(base));
    expect(renderNotices(base.slice(1))).not.toBe(renderNotices(base));
  });

  it('changes when a licence changes', () => {
    const relicensed = [{ ...base[0], license: 'GPL-3.0' }, base[1]];
    expect(renderNotices(relicensed)).not.toBe(renderNotices(base));
    expect(renderNotices(relicensed)).toContain('| alpha | GPL-3.0 |');
  });

  it('gives one row to a package present in two versions with the same licence', () => {
    const twice = [...base, { name: 'alpha', version: '2.0.0', license: 'MIT' }];
    expect(renderNotices(twice).match(/^\| alpha \| MIT \|$/gm)).toHaveLength(1);
  });
});

describe('THIRD_PARTY_NOTICES.md', () => {
  const packages = collectProductionPackages(lock);
  const text = read(NOTICES_FILE);

  it('is up to date with package-lock.json (run "npm run notices" if this fails)', () => {
    expect(text).toBe(renderNotices(packages));
  });

  it('lists every production dependency and no test tool', () => {
    for (const p of packages) expect(text).toContain(`| ${p.name} | ${p.license} |`);
    expect(text).not.toContain('| vitest |');
  });

  // A copyleft dependency must be read by a person and discussed in the hand-written notes.
  it('discusses every copyleft production dependency in the notes', () => {
    const notes = text.slice(text.indexOf('## Components that deserve a note'), text.indexOf('## Production dependencies'));
    for (const p of packages.filter((x) => isCopyleft(x.license))) {
      expect(notes, `${p.name} (${p.license}) is copyleft: read its licence and mention it in tools/third-party-notices.js`).toContain(p.name);
    }
  });

  it('has no package with an unknown licence', () => {
    expect(packages.filter((p) => p.license === 'UNKNOWN')).toEqual([]);
  });
});
