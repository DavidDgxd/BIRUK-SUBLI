/*
 * The two action tiles under "Lost or found something?" on the home page (#238).
 *
 * Signed-out visitors get the public lost and found report forms. Office staff
 * record items through intake instead, so a found report (FR-) filed by mistake
 * cannot skip the office's custody record (BS-); the central admin gets the
 * directory and the usage report. The role comes from useStaffAuth(), the same
 * status and isAdmin the site header reads.
 *
 * While the session check is still loading this returns no tiles, as the
 * header does for its staff link: neither set flashes up and then swaps.
 *
 * `tone` picks one of the existing action-tile modifiers, so every state reuses
 * the same two treatments: `found` is the UB green tile for the main action and
 * `lost` the neutral charcoal one beside it.
 */

const PUBLIC_SHORTCUTS = [
  {
    to: '/report/lost',
    icon: 'report_lost',
    tone: 'lost',
    title: 'Report a lost item',
    caption: 'Left something behind? Log the details for counter matching.',
  },
  {
    to: '/report/found',
    icon: 'report_found',
    tone: 'found',
    title: 'Report a found item',
    caption: 'Turned in property? Record it here for the owner.',
  },
];

const STAFF_SHORTCUTS = [
  {
    to: '/staff/intake',
    icon: 'add_box',
    tone: 'found',
    title: 'Record an item',
    caption: 'Take a handed-in item into your office’s custody.',
  },
  {
    to: '/staff/items',
    icon: 'inventory_2',
    tone: 'lost',
    title: 'Held items',
    caption: 'Find, release or transfer what your counter is holding.',
  },
];

const ADMIN_SHORTCUTS = [
  {
    to: '/admin/offices',
    icon: 'apartment',
    tone: 'found',
    title: 'Offices',
    caption: 'Add offices, reset logins and see what each one holds.',
  },
  {
    to: '/admin/usage-report',
    icon: 'dashboard',
    tone: 'lost',
    title: 'Usage report',
    caption: 'Items logged, released and held, office by office.',
  },
];

/** The home page action tiles for a staff session status and admin flag. */
export function homeShortcutsFor(status, isAdmin) {
  if (status === 'unauthenticated') return PUBLIC_SHORTCUTS;
  if (status !== 'authenticated') return [];
  return isAdmin ? ADMIN_SHORTCUTS : STAFF_SHORTCUTS;
}
