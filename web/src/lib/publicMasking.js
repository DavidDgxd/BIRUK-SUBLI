/*
 * Cash and ID/document categories are masked on every public surface: search
 * (#124), browse and item details (#108) and announcement drafts (#106). The
 * category spellings come from the shared taxonomy (#213/#198), and the SQL
 * masking helpers use the same canonical values.
 */

import { isCashCategory, isDocumentCategory } from './categories.js';

/*
 * The single generic public label for every ID/document category (#213):
 * Government and Campus IDs — and legacy combined rows — all surface as
 * 'Documents / IDs', so the public never learns which kind of document it is.
 */
export const DOCUMENT_TITLE = 'Documents / IDs';
export { isDocumentCategory };

/** True when the item is cash, by flag or by category. */
export const isCashItem = ({ category, isCash } = {}) =>
  isCash === true || isCashCategory(category);

/*
 * Found cash is never listed publicly (#237). A search that is about money
 * gets one "ask at the counter" card instead, shown whether or not any cash is
 * held, so the card itself reveals nothing.
 */
const CASH_QUERY_WORDS = new Set([
  'cash', 'money', 'pera', 'perang', 'salapi', 'kuwarta', 'kwarta', 'kuarta',
  'barya', 'coin', 'coins', 'peso', 'pesos', 'piso',
]);

/** True when a typed search is about lost money. */
export function isCashQuery(text) {
  return (text ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .some((word) => CASH_QUERY_WORDS.has(word));
}
