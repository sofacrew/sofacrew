import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Scripts the documentation tells people to run directly (`./start.sh`). On Linux and macOS
// git must record them as executable, otherwise a fresh clone answers "Permission denied".
// Windows does not keep an executable bit on disk, so the check reads the git index.
const SCRIPTS = ['start.sh', 'tools/docker-smoke.sh'];

function indexModes() {
  try {
    const out = execFileSync('git', ['ls-files', '-s', '--', ...SCRIPTS], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return Object.fromEntries(out.split('\n').filter(Boolean).map((line) => {
      const [mode, , , file] = line.split(/\s+/);
      return [file, mode];
    }));
  } catch {
    return null; // not a git checkout (for example a Docker build context), or no git installed
  }
}

describe('shell scripts are executable in git', () => {
  const modes = indexModes();
  it.skipIf(!modes || Object.keys(modes).length === 0)('start.sh and the Docker check keep mode 100755', () => {
    for (const script of SCRIPTS) {
      expect(modes[script], script).toBe('100755');
    }
  });
});
