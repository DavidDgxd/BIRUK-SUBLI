import { describe, expect, it } from 'vitest';
import {
  CATEGORIES,
  CATEGORY_HANDLING,
  PERISHABLE_CATEGORY,
  categoryHandling,
  isCashCategory,
  isDocumentCategory,
  isHighValueCash,
  isPerishableCategory,
  normalizeCategory,
} from './categories.js';

describe('item category taxonomy (#198)', () => {
  it('lists each canonical category once, including perishable food', () => {
    expect(new Set(CATEGORIES).size).toBe(CATEGORIES.length);
    for (const name of [
      'General',
      'Documents / IDs',
      'Cash',
      PERISHABLE_CATEGORY,
    ]) {
      expect(CATEGORIES).toContain(name);
    }
  });

  it.each([
    ['  cash ', 'Cash'],
    ['BAGS & WALLETS', 'Bags & Wallets'],
    ['document/id', 'Documents / IDs'],
    ['documents/ids', 'Documents / IDs'],
    ['food', PERISHABLE_CATEGORY],
    ['perishable', PERISHABLE_CATEGORY],
    ['', 'General'],
    [null, 'General'],
  ])('normalises %s to %s', (input, expected) => {
    expect(normalizeCategory(input)).toBe(expected);
  });

  it('keeps an unknown legacy string renderable', () => {
    expect(normalizeCategory('  Umbrella  ')).toBe('Umbrella');
  });

  it('classifies masked and perishable categories from legacy spellings', () => {
    expect(isCashCategory(' cash ')).toBe(true);
    expect(isDocumentCategory('Document/ID')).toBe(true);
    expect(isPerishableCategory('Food')).toBe(true);
    expect(isPerishableCategory('General')).toBe(false);
  });

  it('states the four perishable handling rules', () => {
    const handling = categoryHandling(PERISHABLE_CATEGORY);
    expect(handling).toBe(CATEGORY_HANDLING[PERISHABLE_CATEGORY]);
    expect(handling.rules).toHaveLength(4);
    const rules = handling.rules.join(' ');
    for (const part of [
      /designated food shelf or fridge/i,
      /until the counter closes today/i,
      /photo is still required/i,
      /escalate .* dispose/i,
    ]) {
      expect(rules).toMatch(part);
    }
    expect(categoryHandling('General')).toBeNull();
  });
});

describe('high-value cash threshold (US-46)', () => {
  it('flags cash from exactly one thousand pesos', () => {
    expect(isHighValueCash(999.99)).toBe(false);
    expect(isHighValueCash(1000)).toBe(true);
    expect(isHighValueCash(1500)).toBe(true);
  });

  it('has no amount to flag when the value is missing or invalid', () => {
    expect(isHighValueCash(null)).toBe(false);
    expect(isHighValueCash(undefined)).toBe(false);
    expect(isHighValueCash('')).toBe(false);
    expect(isHighValueCash('abc')).toBe(false);
    expect(isHighValueCash(Number.NaN)).toBe(false);
  });
});
