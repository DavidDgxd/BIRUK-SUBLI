/*
 * Canonical item category taxonomy (#213, building on #198).
 *
 * Intake, public browse/search and announcement drafts read this module, so a
 * category is spelled once, carries 2-3 example items for the counter, and
 * maps to exactly one handling class. The handling class is only stored here
 * for now; enforcing retention/disposal from it is a later story (#197).
 *
 * `items.category` is free text in Postgres: older rows can hold a legacy
 * spelling (for example `Document/ID`) or a label that is no longer offered
 * (`General`, `Personal Accessories`, `Bags & Wallets`). normalizeCategory()
 * canonicalises what it recognises — including unambiguous renames — and
 * leaves an unrecognised split untouched, so those rows still render and stay
 * searchable. It never guesses a split: the old combined Documents / IDs is
 * not mapped to Government vs Campus, and Bags & Wallets is not mapped to
 * bags vs wallets. The column therefore has no CHECK constraint.
 *
 * Both ID/document categories (and every legacy document spelling) are masked
 * on public surfaces via isDocumentCategory(); the public label is the single
 * generic DOCUMENT_TITLE in publicMasking.js, never the subtype. `Cash` keeps
 * the six-month finder-reward behaviour, and `Food & Perishables` carries the
 * handling rules shown before submit.
 */

export const CASH_CATEGORY = 'Cash';
export const GOVERNMENT_DOCUMENT_CATEGORY = 'Government IDs & Documents';
export const CAMPUS_DOCUMENT_CATEGORY = 'Campus IDs & Documents';
export const FOOD_CATEGORY = 'Food & Perishables';
export const OTHER_CATEGORY = 'Other';

/* Legacy combined label: kept only so old rows normalise to a stable,
 * still-masked spelling. It is never offered at intake. */
const LEGACY_DOCUMENT_CATEGORY = 'Documents / IDs';

export const HANDLING_CLASSES = Object.freeze([
  'cash',
  'valuable',
  'sensitive',
  'perishable',
  'general',
]);

/**
 * The categories offered at intake, in display order. `examples` are the
 * 2-3 quick confirming items shown under the dropdown; `handlingNote` is the
 * one-line handling consequence for the class.
 */
export const CATEGORY_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'Electronics & Gadgets',
    examples: Object.freeze(['phones', 'tablets and laptops', 'chargers and smartwatches']),
    handlingClass: 'valuable',
    handlingNote: 'Valuable — store it securely and hand it over at the end of the shift.',
  }),
  Object.freeze({
    name: 'Wallets & Purses',
    examples: Object.freeze(['wallets', 'coin purses', 'card holders']),
    handlingClass: 'valuable',
    handlingNote: 'Valuable — store it securely and hand it over at the end of the shift.',
  }),
  Object.freeze({
    name: CASH_CATEGORY,
    examples: Object.freeze(['loose bills and coins', 'an envelope with money']),
    handlingClass: 'cash',
    handlingNote: 'Cash — the six-month finder reward clock applies.',
  }),
  Object.freeze({
    name: GOVERNMENT_DOCUMENT_CATEGORY,
    examples: Object.freeze(['passports and licences', 'national or city IDs', 'bank cards']),
    handlingClass: 'sensitive',
    handlingNote: 'Sensitive — turn it over to the issuing authority or the city.',
  }),
  Object.freeze({
    name: CAMPUS_DOCUMENT_CATEGORY,
    examples: Object.freeze(['UB student or staff IDs', 'UB forms', 'UB certificates']),
    handlingClass: 'sensitive',
    handlingNote: 'Sensitive — turn it over to the OSA.',
  }),
  Object.freeze({
    name: 'Keys & Keychains',
    examples: Object.freeze(['room and car keys', 'keychains with fobs']),
    handlingClass: 'sensitive',
    handlingNote: 'Sensitive — prioritise returning it to the owner.',
  }),
  Object.freeze({
    name: 'Bags & Luggage',
    examples: Object.freeze(['backpacks and tote bags', 'handbags', 'suitcases']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: 'Eyewear',
    examples: Object.freeze(['eyeglasses', 'sunglasses', 'glasses cases']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: 'Jewelry & Watches',
    examples: Object.freeze(['rings and necklaces', 'bracelets', 'non-smart watches']),
    handlingClass: 'valuable',
    handlingNote: 'Valuable — store it securely and hand it over at the end of the shift.',
  }),
  Object.freeze({
    name: 'Clothing & Uniforms',
    examples: Object.freeze(['jackets and caps', 'PE uniforms', 'shoes']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: 'Books & School Supplies',
    examples: Object.freeze(['textbooks and notebooks', 'calculators', 'art supplies']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: 'Umbrellas & Rain Gear',
    examples: Object.freeze(['umbrellas', 'raincoats']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: 'Water Bottles & Tumblers',
    examples: Object.freeze(['reusable bottles', 'flasks and tumblers']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: 'Sports & PE Equipment',
    examples: Object.freeze(['balls and rackets', 'gym gear']),
    handlingClass: 'general',
    handlingNote: 'General handling.',
  }),
  Object.freeze({
    name: FOOD_CATEGORY,
    examples: Object.freeze(['packed meals', 'snacks', 'drinks']),
    handlingClass: 'perishable',
    handlingNote: 'Perishable — it is disposed of quickly; see the rules below.',
  }),
  Object.freeze({
    name: OTHER_CATEGORY,
    examples: Object.freeze([]),
    handlingClass: 'general',
    handlingNote: 'Only when nothing else fits — describe the item in the Item Name and the private verification notes.',
  }),
]);

/** The category names offered at intake, in display order. */
export const CATEGORIES = Object.freeze(
  CATEGORY_DEFINITIONS.map((definition) => definition.name),
);

const DEFINITION_BY_NAME = new Map(
  CATEGORY_DEFINITIONS.map((definition) => [definition.name.toLowerCase(), definition]),
);

/*
 * Legacy and shorthand spellings, lowercased to match normalizeCategory().
 * Only unambiguous values map: renames of a single old category. Splits
 * (Documents / IDs, Bags & Wallets, Personal Accessories, General) are
 * deliberately absent so the typed legacy label survives untouched.
 */
const CATEGORY_ALIASES = new Map([
  ['document/id', LEGACY_DOCUMENT_CATEGORY],
  ['document / id', LEGACY_DOCUMENT_CATEGORY],
  ['documents/ids', LEGACY_DOCUMENT_CATEGORY],
  ['documents / ids', LEGACY_DOCUMENT_CATEGORY],
  ['electronics', 'Electronics & Gadgets'],
  ['clothing', 'Clothing & Uniforms'],
  ['keys', 'Keys & Keychains'],
  ['perishable', FOOD_CATEGORY],
  ['perishables', FOOD_CATEGORY],
  ['perishable / food', FOOD_CATEGORY],
  ['food', FOOD_CATEGORY],
  ['foods', FOOD_CATEGORY],
]);

/**
 * Canonical spelling for a known label, the trimmed original otherwise.
 * Blank legacy values fall back to Other so a display string always exists;
 * the intake form still requires an explicit choice before submit.
 */
export function normalizeCategory(value) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return OTHER_CATEGORY;
  const key = text.toLowerCase();
  return DEFINITION_BY_NAME.get(key)?.name ?? CATEGORY_ALIASES.get(key) ?? text;
}

/** The intake definition for a category, or null for a legacy/unknown label. */
export const categoryDefinition = (category) =>
  DEFINITION_BY_NAME.get(normalizeCategory(category).toLowerCase()) ?? null;

/**
 * The single handling class for a canonical category ('cash', 'valuable',
 * 'sensitive', 'perishable' or 'general'); null for legacy/unknown labels,
 * whose handling cannot be guessed.
 */
export const handlingClassFor = (category) =>
  categoryDefinition(category)?.handlingClass ?? null;

export const isCashCategory = (category) =>
  normalizeCategory(category) === CASH_CATEGORY;

/* Both ID categories, plus every legacy document spelling, mask publicly. */
const DOCUMENT_CATEGORIES = new Set([
  GOVERNMENT_DOCUMENT_CATEGORY,
  CAMPUS_DOCUMENT_CATEGORY,
  LEGACY_DOCUMENT_CATEGORY,
]);

/**
 * Cash at or above this amount is high value (US-46). The database derives the
 * same flag from the stored amount; this copy drives the intake preview and the
 * counter filter, so keep the two thresholds in step.
 */
export const HIGH_VALUE_CASH_THRESHOLD = 1000;

/** True when an amount, numeric or typed, is high-value cash. */
export function isHighValueCash(amount) {
  const value = Number(amount);
  return Number.isFinite(value) && value >= HIGH_VALUE_CASH_THRESHOLD;
}
export const isDocumentCategory = (category) =>
  DOCUMENT_CATEGORIES.has(normalizeCategory(category));

export const isPerishableCategory = (category) =>
  normalizeCategory(category) === FOOD_CATEGORY;

export const isOtherCategory = (category) =>
  normalizeCategory(category) === OTHER_CATEGORY;

/** Handling guidance for categories that need special care; null otherwise. */
export const CATEGORY_HANDLING = Object.freeze({
  [FOOD_CATEGORY]: Object.freeze({
    title: 'Food & Perishables handling',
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
