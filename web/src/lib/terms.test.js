import { describe, expect, it } from 'vitest';
import { TERMS_UPDATED_LABEL, TERMS_VERSION } from './terms.js';

describe('terms constants', () => {
  it('uses a date-based version', () => {
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('shows a readable last-updated date', () => {
    expect(TERMS_UPDATED_LABEL.trim().length).toBeGreaterThan(0);
  });
});
