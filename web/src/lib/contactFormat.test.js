import { describe, expect, it } from 'vitest';
import { isValidContact } from './contactFormat.js';

describe('isValidContact (#231)', () => {
  it.each([
    'juan.delacruz@example.com',
    'juan+found@example.co.ph',
    'a@b.co',
  ])('accepts the email %s', (value) => {
    expect(isValidContact(value)).toBe(true);
  });

  it.each([
    '09171234567',
    '+639171234567',
    '+63 917 123 4567',
    '0917-123-4567',
    '0917\t123\t4567',
    ' 0917 123 4567 ',
  ])('accepts the Philippine mobile %s', (value) => {
    expect(isValidContact(value)).toBe(true);
  });

  it.each([
    '',
    '   ',
    '67',
    'hello world',
    'not-an-email',
    'juan@example',
    'juan@example.c',
    'juan@@example.com',
    '@example.com',
    '0917123456', // one digit short
    '091712345678', // one digit long
    '+63917123456', // one digit short
    '08171234567', // not a mobile prefix
    '+1 917 123 4567', // not a Philippine number
  ])('rejects %j', (value) => {
    expect(isValidContact(value)).toBe(false);
  });

  it('rejects nullish values', () => {
    expect(isValidContact(null)).toBe(false);
    expect(isValidContact(undefined)).toBe(false);
  });
});
