/*
 * Cash and Documents / IDs are masked on every public surface: search (#124),
 * browse and item details (#108) and announcement drafts (#106). The category
 * spellings come from the shared taxonomy (#198), and the SQL masking helpers
 * use the same canonical values.
 */

import { DOCUMENT_CATEGORY, isCashCategory, isDocumentCategory } from './categories.js';

export const DOCUMENT_TITLE = DOCUMENT_CATEGORY;
export { isDocumentCategory };

/** True when the item is cash, by flag or by category. */
export const isCashItem = ({ category, isCash } = {}) =>
  isCash === true || isCashCategory(category);
