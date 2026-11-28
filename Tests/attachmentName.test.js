import { describe, it, expect } from 'vitest';
import { safeAttachmentName } from '../server/transcode/ffmpegWrapper.js';

describe('safeAttachmentName', () => {
  it('keeps a simple name, prefixed with its index', () => {
    expect(safeAttachmentName(39, 'ARIALNB.ttf')).toBe('39_ARIALNB.ttf');
  });

  it('replaces spaces (real case: ffmpeg refused this name and the whole job failed)', () => {
    expect(safeAttachmentName(41, 'Adobe Arabic Bold Italic.otf')).toBe('41_Adobe_Arabic_Bold_Italic.otf');
  });

  it('lets through no path separator and no parent-directory segment', () => {
    for (const hostile of ['../../evil.ttf', '..\\..\\evil.ttf', '/etc/passwd', 'C:\\Windows\\x.ttf', 'a/../b.ttf']) {
      const out = safeAttachmentName(7, hostile);
      expect(out).not.toMatch(/[\/]/);
      expect(out).not.toContain('..');
      expect(out.startsWith('7_')).toBe(true);
    }
  });

  it('neutralises special and control characters', () => {
    const out = safeAttachmentName(3, 'we<>ird:"|?*\t\nname.ttf');
    expect(out).toMatch(/^3_[A-Za-z0-9._-]+\.ttf$/);
  });

  it('does not break on a missing or empty name, or one without an extension', () => {
    expect(safeAttachmentName(5, null)).toBe('5_font');
    expect(safeAttachmentName(5, '')).toBe('5_font');
    expect(safeAttachmentName(5, 'monfichier')).toBe('5_monfichier');
    expect(safeAttachmentName(5, '.ttf')).toBe('5_ttf');
  });

  it('rejects a suspicious extension rather than copying it', () => {
    expect(safeAttachmentName(2, 'x.ttf; rm -rf')).not.toMatch(/[; ]/);
    expect(safeAttachmentName(2, 'x.averylongextension')).toBe('2_x'); // extension dropped, the index keeps the name unique
  });

  it('bounds the length', () => {
    expect(safeAttachmentName(1, `${'a'.repeat(500)}.ttf`).length).toBeLessThanOrEqual(90);
  });

  it('guarantees uniqueness: the same name on two indexes gives two names', () => {
    expect(safeAttachmentName(10, 'a b.ttf')).not.toBe(safeAttachmentName(11, 'a b.ttf'));
    expect(safeAttachmentName(10, 'a b.ttf')).not.toBe(safeAttachmentName(11, 'a_b.ttf'));
  });
});
