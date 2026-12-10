import { describe, expect, it } from 'vitest';
import { homeShortcutsFor } from './homeShortcuts.js';

const paths = (shortcuts) => shortcuts.map((shortcut) => shortcut.to);

describe('homeShortcutsFor', () => {
  it('gives signed-out visitors the public report forms', () => {
    expect(paths(homeShortcutsFor('unauthenticated', false))).toEqual([
      '/report/lost',
      '/report/found',
    ]);
  });

  it('gives office staff intake and their held items', () => {
    expect(paths(homeShortcutsFor('authenticated', false))).toEqual([
      '/staff/intake',
      '/staff/items',
    ]);
  });

  it('gives the central admin the directory and usage report', () => {
    expect(paths(homeShortcutsFor('authenticated', true))).toEqual([
      '/admin/offices',
      '/admin/usage-report',
    ]);
  });

  it('shows no tiles while the session is still loading', () => {
    expect(homeShortcutsFor('loading', false)).toEqual([]);
  });

  it('ignores a stale admin flag once signed out', () => {
    expect(paths(homeShortcutsFor('unauthenticated', true))).toEqual([
      '/report/lost',
      '/report/found',
    ]);
  });

  it('labels every tile and uses only the two existing tile tones', () => {
    for (const [status, isAdmin] of [
      ['unauthenticated', false],
      ['authenticated', false],
      ['authenticated', true],
    ]) {
      for (const shortcut of homeShortcutsFor(status, isAdmin)) {
        expect(shortcut.title).toBeTruthy();
        expect(shortcut.caption).toBeTruthy();
        expect(['lost', 'found']).toContain(shortcut.tone);
      }
    }
  });
});
