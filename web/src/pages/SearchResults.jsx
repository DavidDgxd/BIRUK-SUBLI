import { useEffect, useRef, useState } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import SiteFooter from '../components/SiteFooter.jsx';
import ResultCard from '../components/ResultCard.jsx';
import SearchFilters from '../components/SearchFilters.jsx';
import SearchPanel from '../components/SearchPanel.jsx';
import Icon from '../components/Icon.jsx';
import { listOfficeOptions } from '../lib/offices.js';
import { BROWSE_PAGE_SIZE, listPublicItems } from '../lib/publicItems.js';
import { isCashQuery } from '../lib/publicMasking.js';
import { searchItems } from '../lib/searchItems.js';
import { useStaffAuth } from '../context/StaffAuthContext.jsx';

const ERROR_COPY = {
  'ai-unreachable':
    'Search is temporarily unavailable. Please try again in a moment.',
  'ai-failed':
    'We could not search for that description. Try a few words instead.',
  'ai-bad-response': 'Search ran into a problem. Please try again.',
  db: 'We could not load results right now. Please try again.',
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function readDate(value) {
  return DATE_PATTERN.test(value ?? '') ? value : '';
}

function readPage(value) {
  const page = Number.parseInt(value ?? '1', 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
}
// Found cash is never listed (#237). Shown for every cash search, whether or
// not any cash is held, so the card reveals nothing about what is in custody.
function CashNotice() {
  return (
    <section className="state" aria-labelledby="cash-notice-title">
      <h2 id="cash-notice-title" className="state__title">
        Lost money?
      </h2>
      <p className="state__text">
        For privacy and safety, this site doesn&apos;t show amounts or other
        details of found cash. Ask at a lost-and-found counter and describe the
        amount, the bills or coins, and where and when you lost it. Staff will
        check their records.
      </p>
      <div className="state__actions">
        <Link className="btn btn--primary" to="/offices">
          <Icon name="location_on" />
          Find a counter
        </Link>
      </div>
    </section>
  );
}

function ResultList({ items, possible = false }) {
  return (
    <ul className="results__list">
      {items.map((item) => (
        <li key={item.id}>
          <ResultCard item={item} possible={possible} />
        </li>
      ))}
    </ul>
  );
}

function requestKey(
  q,
  exact,
  photo,
  office,
  dateFrom,
  dateTo,
  attempt,
) {
  return [
    q,
    exact,
    photo ? `${photo.name}:${photo.size}` : '',
    office,
    dateFrom,
    dateTo,
    attempt,
  ].join('|');
}

export default function SearchResults({ browse = false }) {
  const [params] = useSearchParams();
  const { state: locationState } = useLocation();
  const navigate = useNavigate();
  // Staff and the central admin record items through intake, not the public
  // lost report (#238), so only a signed-out visitor is offered that form.
  const { status: staffStatus } = useStaffAuth();
  const q = (params.get('q') ?? '').trim();
  const office = (params.get('office') ?? '').trim();
  const dateFrom = readDate(params.get('from'));
  const dateTo = readDate(params.get('to'));
  const page = browse ? readPage(params.get('page')) : 1;
  // "Search my exact words" (US-23). The flag holds the query it was chosen
  // for, because the compact SearchPanel copies every param into the next
  // search: a bare exact=1 would silently stick to whatever is typed next.
  const exact = Boolean(q) && params.get('exact') === q;
  const photo =
    locationState?.photo instanceof File ? locationState.photo : null;
  const hasQuery = Boolean(q || photo);
  const hasFilters = Boolean(office || dateFrom || dateTo);

  // `?color=` was retired in #228. Drop it from old shared links so the search
  // bar and filters, which copy the current params forward, don't keep it.
  useEffect(() => {
    if (!params.has('color')) return;
    const nextParams = new URLSearchParams(params);
    nextParams.delete('color');
    navigate(
      { pathname: browse ? '/browse' : '/search', search: nextParams.toString() },
      { replace: true, state: locationState },
    );
  }, [params, browse, navigate, locationState]);

  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState(null); // { key, best, possible, state, expandedText, additions } or { key, error }
  const [officeOptions, setOfficeOptions] = useState(null);
  const [focusToken, setFocusToken] = useState(0);
  const headingRef = useRef(null);

  useEffect(() => {
    if (!hasQuery) return undefined;
    const controller = new AbortController();
    const key = requestKey(
      q,
      exact,
      photo,
      office,
      dateFrom,
      dateTo,
      attempt,
    );

    searchItems({
      text: q,
      photo,
      office: office || null,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      expand: !exact,
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) setOutcome({ key, ...result });
      })
      .catch((error) => {
        if (controller.signal.aborted || error.name === 'AbortError') return;
        setOutcome({ key, error });
      });

    return () => controller.abort();
  }, [hasQuery, q, exact, photo, office, dateFrom, dateTo, attempt]);

  const browseKey = [office, dateFrom, dateTo, page, attempt].join('|');
  useEffect(() => {
    if (!browse) return undefined;
    const controller = new AbortController();
    listPublicItems({ page, office, dateFrom, dateTo, signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setOutcome({ key: browseKey, ...result }); })
      .catch((error) => { if (!controller.signal.aborted && error.name !== 'AbortError') setOutcome({ key: browseKey, error }); });
    return () => controller.abort();
  }, [browse, page, office, dateFrom, dateTo, attempt, browseKey]);

  // The filter only needs the active offices' id and name. A failure leaves the
  // office select with "All offices"; the other filters and the search itself
  // still work.
  useEffect(() => {
    if (!hasQuery && !browse) return undefined;
    const controller = new AbortController();

    listOfficeOptions({ signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted) setOfficeOptions(rows);
      })
      .catch((error) => {
        if (controller.signal.aborted || error.name === 'AbortError') return;
        setOfficeOptions([]);
      });

    return () => controller.abort();
  }, [hasQuery, browse]);

  // The filter panel's unapplied values. The URL is the source of truth, so a
  // Clear, Back or shared link resets the draft to what is actually applied.
  const [filterDraft, setFilterDraft] = useState({ office, dateFrom, dateTo });
  const [filterError, setFilterError] = useState('');
  const [filterFocusToken, setFilterFocusToken] = useState(0);
  useEffect(() => {
    setFilterDraft({ office, dateFrom, dateTo });
    setFilterError('');
  }, [office, dateFrom, dateTo]);

  function changeFilterDraft(next) {
    setFilterDraft(next);
    setFilterError('');
  }

  // Returns false, and shows the error, when the draft range is impossible.
  function checkFilterDraft() {
    const { dateFrom: from, dateTo: to } = filterDraft;
    if (from && to && from > to) {
      setFilterError('The start date must be on or before the end date.');
      return false;
    }
    return true;
  }

  function submitFilters() {
    if (checkFilterDraft()) applyFilters(filterDraft);
  }

  // Pressing Search must not drop filters that are on screen but were never
  // applied (#232), so the search bar applies the draft along with the text.
  function includePendingFilters(nextParams) {
    if (!checkFilterDraft()) {
      setFilterFocusToken((token) => token + 1);
      return false;
    }
    writeFilters(nextParams, filterDraft);
    return true;
  }

  function writeFilters(nextParams, next) {
    if (next.office) nextParams.set('office', next.office);
    else nextParams.delete('office');
    if (next.dateFrom) nextParams.set('from', next.dateFrom);
    else nextParams.delete('from');
    if (next.dateTo) nextParams.set('to', next.dateTo);
    else nextParams.delete('to');
  }

  function applyFilters(next) {
    const nextParams = new URLSearchParams(params);

    writeFilters(nextParams, next);
    if (browse) nextParams.delete('page');

    const pathname = browse ? '/browse' : '/search';
    navigate(
      { pathname, search: nextParams.toString() },
      { replace: true, state: locationState },
    );
  }

  function goToPage(next) {
    const nextParams = new URLSearchParams(params);
    if (next <= 1) nextParams.delete('page');
    else nextParams.set('page', String(next));
    navigate(
      { pathname: '/browse', search: nextParams.toString() },
      { state: locationState },
    );
  }

  function clearFilters() {
    const empty = { office: '', dateFrom: '', dateTo: '' };
    setFilterDraft(empty);
    setFilterError('');
    applyFilters(empty);
  }

  // A pushed history entry, so Back returns to the other wording.
  function wordingLink(nextExact) {
    const nextParams = new URLSearchParams(params);
    if (nextExact) nextParams.set('exact', q);
    else nextParams.delete('exact');
    return { pathname: '/search', search: nextParams.toString() };
  }

  const loading =
    hasQuery &&
    outcome?.key !==
      requestKey(q, exact, photo, office, dateFrom, dateTo, attempt);
  const error = !browse && !loading && outcome?.error;
  const best = !loading && !error && outcome?.best ? outcome.best : null;
  const possible =
    !loading && !error && outcome?.possible ? outcome.possible : null;
  const state = !browse && !loading && !error ? outcome?.state : null;
  const browseLoading = browse && outcome?.key !== browseKey;
  const browseError = browse && !browseLoading && outcome?.error;
  const browseItems = browse && !browseLoading && !browseError ? (outcome?.items ?? []) : [];
  const browseHasNext = browse && !browseLoading && !browseError && outcome?.hasNext;
  const announcement =
    state === 'results'
      ? `${best.length} best ${best.length === 1 ? 'match' : 'matches'}${
          possible.length
            ? ` and ${possible.length} possible ${
                possible.length === 1 ? 'match' : 'matches'
              }`
            : ''
        } found.`
      : state === 'possible'
        ? `No confident match. Showing ${possible.length} possible ${
            possible.length === 1 ? 'match' : 'matches'
          }.`
        : state === 'none'
          ? 'No close match found.'
          : '';
  const browseAnnouncement = browse && !browseLoading && !browseError
    ? `${browseItems.length} held ${browseItems.length === 1 ? 'item' : 'items'} on page ${page}.`
    : '';

  // Also on a wording switch: the link that was clicked unmounts, and focus
  // would otherwise fall to <body>.
  useEffect(() => {
    headingRef.current?.focus();
  }, [exact]);

  // SearchPanel carries the old exact= into a new search. It is already inert
  // (it no longer equals q), but drop it so a copied link stays clean and
  // re-typing the original phrase does not silently re-enable exact mode.
  const staleExact = params.has('exact') && !exact;
  useEffect(() => {
    if (!staleExact) return;
    const nextParams = new URLSearchParams(params);
    nextParams.delete('exact');
    navigate(
      { pathname: '/search', search: nextParams.toString() },
      { replace: true, state: locationState },
    );
  }, [staleExact, params, navigate, locationState]);

  // The expansion is additive: the typed words are still searched, with these
  // English synonyms alongside them. Hidden while loading so stale additions
  // never label new results.
  const additions = !browse && !loading && !exact && outcome?.additions?.length
    ? outcome.additions
    : null;

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <div className="shell">
        <SiteHeader />
        <main id="main" className="results">
          <div className="page-head">
            <h1 tabIndex={-1} ref={headingRef}>
              {browse ? 'Browse held items' : 'Search results'}
            </h1>
            {browse && (
              <p className="lead">
                Newest first. Found cash isn&apos;t listed; ask at a counter.
              </p>
            )}
            {hasQuery && (
              <SearchPanel
                compact
                initialQuery={q}
                initialPhoto={photo}
                focusToken={focusToken}
                onBeforeSearch={includePendingFilters}
              />
            )}
            {hasQuery && photo && (
              <p className="results__query">Photo attached</p>
            )}
            {additions && (
              <p className="results__expanded">
                Also matching: {additions.map((word) => `“${word}”`).join(', ')}
                .{' '}
                <Link to={wordingLink(true)} state={locationState}>
                  Search my exact words
                </Link>
              </p>
            )}
            {exact && (
              <p className="results__expanded">
                Searched using your own words, without adding synonyms.{' '}
                <Link to={wordingLink(false)} state={locationState}>
                  Add English synonyms instead
                </Link>
              </p>
            )}
          </div>

          {(hasQuery || browse) && (
            <SearchFilters
              offices={officeOptions}
              office={office}
              dateFrom={dateFrom}
              dateTo={dateTo}
              draft={filterDraft}
              error={filterError}
              onDraftChange={changeFilterDraft}
              onApply={submitFilters}
              onClear={clearFilters}
              focusToken={filterFocusToken}
            />
          )}

          {!browse && isCashQuery(q) && <CashNotice />}

          {!hasQuery && !browse && (
            <section className="state">
              <h2 className="state__title">Nothing to search yet</h2>
              <p className="state__text">
                Describe your item or add a photo to see which
                office is holding it.
              </p>
              <div className="state__actions">
                <Link className="btn btn--primary" to="/">
                  <Icon name="search" />
                  Start a search
                </Link>
              </div>
            </section>
          )}
          {browseLoading && <p className="loading" role="status">Loading held items&hellip;</p>}
          {browseError && (
            <section className="state state--error" role="alert">
              <h2 className="state__title">Something went wrong</h2>
              <p className="state__text">We could not load held items right now.</p>
            </section>
          )}
          {browse && !browseLoading && !browseError && browseItems.length === 0 && (
            <section className="state">
              <h2 className="state__title">{hasFilters ? 'No held items in that range' : 'No held items'}</h2>
              <p className="state__text">{hasFilters ? 'Try a wider date range or another holding office.' : 'Nothing is being held right now.'}</p>
            </section>
          )}
          {(browseItems.length > 0 || page > 1) && (
            <>
              {browseItems.length > 0 && (
                <ul className="results__list">
                  {browseItems.map((item) => <li key={item.id}><ResultCard item={item} browse /></li>)}
                </ul>
              )}
              <nav className="pager" aria-label="Browse pages">
                <button type="button" className="btn btn--quiet" onClick={() => page > 1 && goToPage(page - 1)} disabled={page <= 1}>
                  <Icon name="arrow_back" size={17} />Previous
                </button>
                <span className="pager__status">Page {page} · Up to {BROWSE_PAGE_SIZE} per page</span>
                <button type="button" className="btn btn--quiet" onClick={() => browseHasNext && goToPage(page + 1)} aria-disabled={!browseHasNext}>
                  Next<Icon name="arrow_forward" size={17} />
                </button>
              </nav>
            </>
          )}

          {loading && (
            <p className="loading" role="status">
              <Icon name="search" className="icon--pulse" />
              Searching the ledger…
            </p>
          )}

          {error && (
            <section className="state state--error" role="alert">
              <h2 className="state__title">Something went wrong</h2>
              <p className="state__text">
                {ERROR_COPY[error.code] ?? ERROR_COPY.db}
              </p>
              {import.meta.env.DEV && (
                <p className="state__debug">{error.message}</p>
              )}
              <div className="state__actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  <Icon name="refresh" />
                  Try again
                </button>
              </div>
            </section>
          )}

          <p className="visually-hidden" role="status" aria-live="polite">
            {announcement || browseAnnouncement}
          </p>

          {state === 'results' && (
            <>
              <h2 className="results__heading">Best matches</h2>
              <p className="results__count">
                {best.length} {best.length === 1 ? 'match' : 'matches'}, best
                first
              </p>
              <ResultList items={best} />
              {possible.length > 0 && (
                <details className="more-matches">
                  <summary>Other possible matches ({possible.length})</summary>
                  <p className="state__text">
                    Weaker matches — check the details before claiming.
                  </p>
                  <ResultList items={possible} possible />
                </details>
              )}
            </>
          )}

          {state === 'possible' && (
            <section className="state" aria-labelledby="possible-matches">
              <h2 id="possible-matches" className="state__title">
                Possible matches
              </h2>
              <p className="state__text">
                We couldn&apos;t find a confident match in the held items. These
                are the closest, but they may not be yours.
              </p>
              <ResultList items={possible} possible />
            </section>
          )}

          {state === 'none' && (
            <section className="state">
              <h2 className="state__title">
                {hasFilters ? 'No items in that range' : 'No close match'}
              </h2>
              <p className="state__text">
                {hasFilters
                  ? 'No held item matches those filters. Try a wider date range or another office.'
                  : 'Nothing in the held inventory is close to that description. Try adding a colour, brand or size, or check back later — new items are added as they are handed in.'}
              </p>
              <div className="state__actions">
                {hasFilters && (
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={clearFilters}
                  >
                    <Icon name="close" />
                    Clear filters
                  </button>
                )}
                <button
                  type="button"
                  className={hasFilters ? 'btn' : 'btn btn--primary'}
                  onClick={() => setFocusToken((n) => n + 1)}
                >
                  <Icon name="search" />
                  Search again
                </button>
                {!hasFilters && staffStatus === 'unauthenticated' && (
                  <Link className="btn btn--quiet" to="/report/lost">
                    <Icon name="description" />
                    Report it lost
                  </Link>
                )}
              </div>
            </section>
          )}
        </main>
        <SiteFooter />
      </div>
    </>
  );
}
