import { test as base, expect } from '@playwright/test';

/*
 * Network and storage fakes for the end-to-end suite.
 *
 * Nothing in the app is changed for tests. Supabase and the AI service are
 * answered at the network boundary, and a signed-in staff or admin visit is a
 * session placed where supabase-js stores it, so the real StaffGate and auth
 * context resolve it the same way they would after a sign-in.
 */

const PROJECT_REF = 'vwegcexuyznfsbgzurxa';
const STORAGE_KEY = `sb-${PROJECT_REF}-auth-token`;
const IMAGE_EMBEDDING = Array.from({ length: 512 }, (_, index) =>
  index === 0 ? 1 : 0,
);
const TEXT_EMBEDDING = Array.from({ length: 384 }, (_, index) =>
  index === 0 ? 1 : 0,
);

export const OFFICE = {
  id: 'UB_SECURITY',
  name: 'University of Baguio Security Office',
  address: 'University of Baguio, Gen. Luna Road, Baguio',
  counter_hours: 'Mon–Fri, 8:00–17:00',
  phone_number: '074 000 0000',
  map_pin: null,
  status: 'active',
  auth_user_id: 'user-office',
  created_at: '2026-10-01T00:00:00Z',
};

/* US-39: every staff intake records the terms version, so success paths must
 * tick the required acknowledgement first. */
export async function acceptIntakeTerms(page) {
  await page
    .getByRole('checkbox', {
      name: /I have read and accept the terms and handling rules/i,
    })
    .check();
}

const USERS = {
  office: {
    id: 'user-office',
    email: 'security@ubaguio.edu.ph',
    app_metadata: {},
  },
  admin: {
    id: 'user-admin',
    email: 'admin@ubaguio.edu.ph',
    app_metadata: { role: 'central_admin' },
  },
};

function storedSession(user) {
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60 * 24;
  return {
    access_token: 'e2e-access-token',
    refresh_token: 'e2e-refresh-token',
    token_type: 'bearer',
    expires_in: 60 * 60 * 24,
    expires_at: expiresAt,
    user: { aud: 'authenticated', role: 'authenticated', ...user },
  };
}

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function mockBackends(page, role) {
  const user = role ? USERS[role] : null;

  await page.route(`https://${PROJECT_REF}.supabase.co/**`, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const wantsObject = (request.headers().accept ?? '').includes(
      'vnd.pgrst.object',
    );

    if (url.pathname.startsWith('/auth/v1/user')) {
      return user ? json(route, user) : json(route, { msg: 'no session' }, 401);
    }
    if (url.pathname.startsWith('/auth/v1/')) return json(route, {});

    if (url.pathname === '/rest/v1/offices') {
      const ownOffice =
        role === 'office' && url.searchParams.has('auth_user_id');
      if (url.searchParams.has('auth_user_id')) {
        if (wantsObject) return json(route, ownOffice ? OFFICE : null);
        return json(route, ownOffice ? [OFFICE] : []);
      }
      return json(route, [OFFICE]);
    }
    if (url.pathname === '/rest/v1/rpc/list_office_logins') {
      return json(route, [{ office_id: OFFICE.id, email: USERS.office.email }]);
    }
    if (url.pathname === '/rest/v1/rpc/list_public_items') {
      const held = (id, title, category, imageUrl, dateReceived) => ({
        id, title, category, status: 'held', image_url: imageUrl,
        date_received: dateReceived, holding_office_id: OFFICE.id,
        holding_office_name: OFFICE.name,
      });
      return json(route, [
        held('11111111-1111-1111-1111-111111111111', 'Blue umbrella', 'Umbrella', null, '2026-11-01'),
        held('22222222-2222-2222-2222-222222222222', 'Juan Dela Cruz ID', 'Government IDs & Documents', 'id.jpg', '2026-11-02'),
      ]);
    }
    // US-16: the receipt panel asks for reverse matches right after a custody
    // submit. Defaults keep every flow that does not care about flags on the
    // clean no-matches path, and give a submit without its own mock a valid
    // one-row receipt instead of a null reference.
    if (url.pathname === '/rest/v1/rpc/submit_staff_custody') {
      return json(route, [
        { ref_code: 'BS-0000', item_id: 'e2e-item-default' },
      ]);
    }
    if (url.pathname === '/rest/v1/rpc/match_lost_reports') {
      return json(route, []);
    }
    if (url.pathname === '/rest/v1/rpc/dismiss_lost_report_match') {
      return json(route, {});
    }
    // US-37: the sign-in form appends an attempt, and the admin history page
    // reads it back. Defaults are quiet so unrelated flows are unaffected.
    if (url.pathname === '/rest/v1/rpc/record_login_attempt') {
      return json(route, null);
    }
    if (url.pathname === '/rest/v1/rpc/admin_list_login_history') {
      return json(route, []);
    }
    if (url.pathname === '/rest/v1/rpc/get_usage_report') {
      return json(route, [
        {
          office_id: OFFICE.id,
          office_name: OFFICE.name,
          items_logged: 4,
          items_released: 2,
          items_paid_to_finder: 1,
          items_currently_held: 1,
        },
      ]);
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      return json(route, wantsObject ? null : []);
    }
    return json(route, {});
  });

  // The AI service resolves to the page's own host on port 8000. Routes that
  // start a search need a usable embedding; everything else still gets the
  // service-unavailable response.
  await page.route(/:8000\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/embed/text' || path === '/embed/image') {
      return json(route, { vector: IMAGE_EMBEDDING });
    }
    if (path === '/embed/query' || path === '/embed/item-text') {
      return json(route, { vector: TEXT_EMBEDDING });
    }
    return json(route, { detail: 'Not available in tests' }, 503);
  });

  if (user) {
    await page.addInitScript(
      ([key, value]) => window.localStorage.setItem(key, value),
      [STORAGE_KEY, JSON.stringify(storedSession(user))],
    );
  }
}

/*
 * `signedInAs` is null for a public visit, or 'office' / 'admin'. Console
 * errors and uncaught page errors are collected for every test.
 */
export const test = base.extend({
  signedInAs: [null, { option: true }],
  // The fixture callback is named `provide`, not Playwright's usual `use`, so
  // the React hooks lint rule does not mistake it for a hook.
  pageErrors: async ({ page }, provide) => {
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await provide(errors);
  },
  page: async ({ page, signedInAs }, provide) => {
    await mockBackends(page, signedInAs);
    await provide(page);
  },
});

export { expect };

/** Every route under test, with the session it needs to render its content. */
export const ROUTES = [
  { path: '/', role: null },
  { path: '/terms', role: null },
  { path: '/search', role: null },
  { path: '/search?q=umbrella', role: null },
  { path: '/browse', role: null },
  { path: '/report/lost', role: null },
  { path: '/report/found', role: null },
  { path: '/offices', role: null },
  { path: '/staff/login', role: null },
  { path: '/staff/intake', role: 'office' },
  { path: '/staff/items', role: 'office' },
  { path: '/admin/offices', role: 'admin' },
  { path: '/admin/synonyms', role: 'admin' },
  { path: '/admin/login-history', role: 'admin' },
  { path: '/admin/usage-report', role: 'admin' },
];

/** Opens a route and waits until the app has rendered and settled. */
export async function openRoute(page, path) {
  await page.goto(path);
  await page.locator('main').first().waitFor();
  await page.waitForLoadState('networkidle');
}
