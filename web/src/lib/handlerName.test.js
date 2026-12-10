import { describe, expect, it } from 'vitest';
import { validateHandlerName } from './handlerName.js';

describe('validateHandlerName (US-43)', () => {
  it('accepts a real name, trimmed', () => {
    expect(validateHandlerName('Juan Dela Cruz')).toBe('');
    expect(validateHandlerName('  Maria Clara  ')).toBe('');
  });

  it('uses a caller-provided empty message', () => {
    expect(
      validateHandlerName('', {
        emptyMessage: 'Enter your name as the staff releasing this item.',
      }),
    ).toBe('Enter your name as the staff releasing this item.');
    expect(
      validateHandlerName('Juan Dela Cruz', {
        emptyMessage: 'Enter your name as the staff releasing this item.',
      }),
    ).toBe('');
  });

  it('rejects empty and whitespace-only names', () => {
    expect(validateHandlerName('')).toBe('Enter your name.');
    expect(validateHandlerName('   ')).toBe('Enter your name.');
    expect(validateHandlerName(null)).toBe('Enter your name.');
    expect(validateHandlerName(undefined)).toBe('Enter your name.');
  });

  it('rejects names over 80 characters after trimming', () => {
    expect(validateHandlerName('x'.repeat(81))).toBe(
      'Your name must be 80 characters or fewer.',
    );
    expect(validateHandlerName(`  ${'x'.repeat(80)}  `)).toBe('');
    expect(validateHandlerName('x'.repeat(80))).toBe('');
    // Length counts characters like the database, not UTF-16 units.
    expect(validateHandlerName('🙂'.repeat(41))).toBe('');
    expect(validateHandlerName('🙂'.repeat(81))).toBe(
      'Your name must be 80 characters or fewer.',
    );
  });
});
