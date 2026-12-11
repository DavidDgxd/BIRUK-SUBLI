import { describe, expect, it } from 'vitest';
import {
  CAMPUS_DOCUMENT_CATEGORY,
  CATEGORIES,
  CATEGORY_DEFINITIONS,
  CATEGORY_HANDLING,
  FOOD_CATEGORY,
  GOVERNMENT_DOCUMENT_CATEGORY,
  HANDLING_CLASSES,
  categoryDefinition,
  categoryHandling,
  handlingClassFor,
  isCashCategory,
  isDocumentCategory,
  isHighValueCash,
  isOtherCategory,
  isPerishableCategory,
  normalizeCategory,
} from './categories.js';

describe('item category taxonomy (#213)', () => {
  it('lists the reviewed concrete categories once, with no catch-alls left', () => {
    expect(new Set(CATEGORIES).size).toBe(CATEGORIES.length);
    expect(CATEGORIES).toEqual([
      'Electronics & Gadgets',
      'Wallets & Purses',
      'Cash',
      GOVERNMENT_DOCUMENT_CATEGORY,
      CAMPUS_DOCUMENT_CATEGORY,
      'Keys & Keychains',
      'Bags & Luggage',
      'Eyewear',
      'Jewelry & Watches',
      'Clothing & Uniforms',
      'Books & School Supplies',
      'Umbrellas & Rain Gear',
      'Water Bottles & Tumblers',
      'Sports & PE Equipment',
      FOOD_CATEGORY,
      'Other',
    ]);
    for (const retired of ['General', 'Documents / IDs', 'Perishable / Food', 'Electronics', 'Clothing', 'Keys']) {
      expect(CATEGORIES).not.toContain(retired);
    }
  });

  it('gives every offered category examples to choose by and one handling class', () => {
    for (const definition of CATEGORY_DEFINITIONS) {
      expect(HANDLING_CLASSES).toContain(definition.handlingClass);
      expect(definition.handlingNote.trim()).not.toBe('');
      if (definition.name === 'Other') {
        expect(definition.examples).toEqual([]);
      } else {
        expect(definition.examples.length).toBeGreaterThanOrEqual(2);
        expect(definition.examples.length).toBeLessThanOrEqual(3);
      }
      for (const example of definition.examples) {
        expect(example.trim()).not.toBe('');
      }
    }
    expect(CATEGORY_DEFINITIONS.map((d) => d.name)).toEqual([...CATEGORIES]);
  });

  it('maps each handling class to exactly the categories the office described', () => {
    const byClass = (handlingClass) =>
      CATEGORY_DEFINITIONS.filter((d) => d.handlingClass === handlingClass).map((d) => d.name);
    expect(byClass('valuable')).toEqual([
      'Electronics & Gadgets',
      'Wallets & Purses',
      'Jewelry & Watches',
    ]);
    expect(byClass('sensitive')).toEqual([
      GOVERNMENT_DOCUMENT_CATEGORY,
      CAMPUS_DOCUMENT_CATEGORY,
      'Keys & Keychains',
    ]);
    expect(byClass('cash')).toEqual(['Cash']);
    expect(byClass('perishable')).toEqual([FOOD_CATEGORY]);
    expect(byClass('general')).toEqual([
      'Bags & Luggage',
      'Eyewear',
      'Clothing & Uniforms',
      'Books & School Supplies',
      'Umbrellas & Rain Gear',
      'Water Bottles & Tumblers',
      'Sports & PE Equipment',
      'Other',
    ]);
  });

  it.each([
    ['  cash ', 'Cash'],
    ['Electronics', 'Electronics & Gadgets'],
    ['Bags & Luggage', 'Bags & Luggage'],
    ['Clothing', 'Clothing & Uniforms'],
    ['Keys', 'Keys & Keychains'],
    ['Perishable / Food', FOOD_CATEGORY],
    ['food', FOOD_CATEGORY],
    ['perishable', FOOD_CATEGORY],
    ['', 'Other'],
    [null, 'Other'],
  ])('normalises %s to %s', (input, expected) => {
    expect(normalizeCategory(input)).toBe(expected);
  });

  it('keeps legacy splits intact instead of guessing', () => {
    for (const legacy of ['General', 'Personal Accessories', 'Bags & Wallets']) {
      expect(normalizeCategory(legacy)).toBe(legacy);
      expect(categoryDefinition(legacy)).toBeNull();
      expect(handlingClassFor(legacy)).toBeNull();
    }
    // The old combined document label normalises to one stable legacy
    // spelling, but never to either new subtype.
    for (const spelling of ['Documents / IDs', 'Document/ID', ' documents / ids ']) {
      expect(normalizeCategory(spelling)).toBe('Documents / IDs');
      expect(categoryDefinition(spelling)).toBeNull();
      expect(handlingClassFor(spelling)).toBeNull();
    }
  });

  it('keeps an unknown legacy string renderable', () => {
    expect(normalizeCategory('  Umbrella  ')).toBe('Umbrella');
  });

  it('classifies masked, cash, perishable and other from legacy spellings', () => {
    expect(isCashCategory(' cash ')).toBe(true);
    for (const category of [
      GOVERNMENT_DOCUMENT_CATEGORY,
      CAMPUS_DOCUMENT_CATEGORY,
      'Documents / IDs',
      'Document/ID',
      ' documents / ids ',
    ]) {
      expect(isDocumentCategory(category)).toBe(true);
    }
    expect(isDocumentCategory('Electronics & Gadgets')).toBe(false);
    expect(isPerishableCategory('Food')).toBe(true);
    expect(isPerishableCategory('Perishable / Food')).toBe(true);
    expect(isPerishableCategory(FOOD_CATEGORY)).toBe(true);
    expect(isPerishableCategory('General')).toBe(false);
    expect(isOtherCategory('Other')).toBe(true);
    expect(isOtherCategory('General')).toBe(false);
  });

  it('resolves definitions and handling classes through renames', () => {
    expect(categoryDefinition('Electronics')?.name).toBe('Electronics & Gadgets');
    expect(handlingClassFor('Electronics')).toBe('valuable');
    expect(handlingClassFor(GOVERNMENT_DOCUMENT_CATEGORY)).toBe('sensitive');
    expect(handlingClassFor('Cash')).toBe('cash');
    expect(handlingClassFor('Umbrella')).toBeNull();
  });

  it('states the four perishable handling rules under the new name', () => {
    const handling = categoryHandling(FOOD_CATEGORY);
    expect(handling).toBe(CATEGORY_HANDLING[FOOD_CATEGORY]);
    expect(handling.title).toBe('Food & Perishables handling');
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
    expect(categoryHandling('food')).toBe(handling);
    expect(categoryHandling('General')).toBeNull();
    expect(categoryHandling('Electronics & Gadgets')).toBeNull();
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
