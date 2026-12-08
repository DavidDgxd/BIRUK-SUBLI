/*
 * Canonical item category taxonomy (#198).
 *
 * Intake, public browse and announcement drafts read this module, so a
 * category is spelled once. `items.category` is free text in Postgres: older
 * rows can hold a legacy spelling (for example `Document/ID`) or a label that
 * is no longer offered. normalizeCategory() canonicalises what it recognises
 * and leaves an unknown value intact, so those rows still render. That is also
 * why the column has no CHECK constraint: legacy and typed values would block.
 *
 * `Cash` and `Documents / IDs` keep their masking rules on every public
 * surface. `Perishable / Food` carries handling rules shown before submit.
 */

export const CASH_CATEGORY = 'Cash';
export const DOCUMENT_CATEGORY = 'Documents / IDs';
export const PERISHABLE_CATEGORY = 'Perishable / Food';

/** The categories offered at intake, in display order. */
export const CATEGORIES = Object.freeze([
  'General',
  'Electronics',
  'Bags & Wallets',
  DOCUMENT_CATEGORY,
  'Keys',
  'Personal Accessories',
  'Clothing',
  PERISHABLE_CATEGORY,
  CASH_CATEGORY,
  'Other',
]);

/* Legacy and shorthand spellings, lowercased to match normalizeCategory(). */
const CATEGORY_ALIASES = new Map([
  ['document/id', DOCUMENT_CATEGORY],
  ['documents/ids', DOCUMENT_CATEGORY],
  ['perishable', PERISHABLE_CATEGORY],
  ['perishables', PERISHABLE_CATEGORY],
  ['food', PERISHABLE_CATEGORY],
  ['foods', PERISHABLE_CATEGORY],
]);
const CANONICAL_BY_KEY = new Map(
  CATEGORIES.map((category) => [category.toLowerCase(), category]),
);

/** Canonical spelling for a known label, the trimmed original otherwise. */
export function normalizeCategory(value) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'General';
  const key = text.toLowerCase();
  return CANONICAL_BY_KEY.get(key) ?? CATEGORY_ALIASES.get(key) ?? text;
}

export const isCashCategory = (category) =>
  normalizeCategory(category) === CASH_CATEGORY;
export const isDocumentCategory = (category) =>
  normalizeCategory(category) === DOCUMENT_CATEGORY;
export const isPerishableCategory = (category) =>
  normalizeCategory(category) === PERISHABLE_CATEGORY;

/** Handling guidance for categories that need special care; null otherwise. */
export const CATEGORY_HANDLING = Object.freeze({
  [PERISHABLE_CATEGORY]: Object.freeze({
    title: 'Perishable / Food handling',
    rules: Object.freeze([
      'Store it in the designated food shelf or fridge, separate from other items.',
      'Hold it only until the counter closes today; do not store it overnight.',
      'A photo is still required before you submit.',
      'If it is unclaimed at closing, escalate to the officer-in-charge and dispose of it under food-safety rules.',
    ]),
  }),
});

export const categoryHandling = (category) =>
  CATEGORY_HANDLING[normalizeCategory(category)] ?? null;
