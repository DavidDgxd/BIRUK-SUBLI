/*
 * Staff handler names (US-43).
 *
 * The office login is shared, so the name of the staff member working the
 * counter is recorded on the item at intake, release and finder payout.
 * The field always starts empty — it is never pre-filled from an earlier
 * entry — and the database rejects a missing, blank or over-long name, so
 * this check mirrors the RPCs rather than replacing them.
 */

export const HANDLER_NAME_MAX_LENGTH = 80;

/**
 * Name length in characters, counting code points like the database's
 * char_length (String.length counts UTF-16 units and would disagree on
 * names with characters outside the BMP).
 */
export function handlerNameLength(value) {
  return [...String(value ?? '').trim()].length;
}

/**
 * Inline error for a handler name, or '' when it can be recorded.
 * `emptyMessage` lets a form name whose name it is (e.g. "as the staff
 * releasing this item") without comparing against the default copy.
 */
export function validateHandlerName(value, { emptyMessage } = {}) {
  const clean = String(value ?? '').trim();
  if (!clean) return emptyMessage ?? 'Enter your name.';
  if (handlerNameLength(clean) > HANDLER_NAME_MAX_LENGTH) {
    return `Your name must be ${HANDLER_NAME_MAX_LENGTH} characters or fewer.`;
  }
  return '';
}
