/*
 * Terms and handling rules (US-39).
 *
 * Bump TERMS_VERSION whenever the page changes, and keep TERMS_UPDATED_LABEL in
 * step. Every staff intake records the version the officer accepted.
 */
export const TERMS_VERSION = '2026-12-08';
export const TERMS_UPDATED_LABEL = '8 December 2026';

/* US-39: shown inline when the officer tries to record an item without the
 * acknowledgement. Kept here so the form and its tests agree on the wording. */
export const TERMS_ACKNOWLEDGEMENT_REQUIRED =
  'Read and accept the terms and handling rules before recording the item.';

/** Empty when the acknowledgement is checked, otherwise the inline message. */
export function termsAcknowledgementError(accepted) {
  return accepted ? '' : TERMS_ACKNOWLEDGEMENT_REQUIRED;
}
