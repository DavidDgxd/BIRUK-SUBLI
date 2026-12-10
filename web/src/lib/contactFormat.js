/*
 * Contact format check shared by the staff intake and public report forms
 * (#231).
 *
 * A contact must be a believable email address or a Philippine mobile
 * number: `09XXXXXXXXX` or `+639XXXXXXXXX`, with spaces and dashes allowed
 * anywhere. Anything else (`67`, `hello world`) leaves staff with no way to
 * reach the finder or owner, so the forms reject it inline instead of
 * saving it. The email shape adapts the CONTACT_MARKER pattern in
 * announcementDraft.js to a whole-value check; the database mirrors this
 * exact rule in is_valid_contact() so a direct RPC call cannot bypass it.
 */

export const CONTACT_FORMAT_MESSAGE =
  'Enter a valid email address or mobile number (09XXXXXXXXX or +639XXXXXXXXX).';

const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const PH_MOBILE_PATTERN = /^(?:\+639\d{9}|09\d{9})$/;

/** True when the trimmed value is an email or a Philippine mobile number. */
export function isValidContact(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return false;
  if (EMAIL_PATTERN.test(trimmed)) return true;
  return PH_MOBILE_PATTERN.test(trimmed.replace(/[\s-]/g, ''));
}
