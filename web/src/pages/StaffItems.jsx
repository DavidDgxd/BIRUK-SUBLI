import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import SiteFooter from '../components/SiteFooter.jsx';
import StaffGate from '../components/StaffGate.jsx';
import StaffBar from '../components/StaffBar.jsx';
import CloseLostReportPanel from '../components/CloseLostReportPanel.jsx';
import CashReminders from '../components/CashReminders.jsx';
import StaffSearchResults from '../components/StaffSearchResults.jsx';
import OpenLostReports from '../components/OpenLostReports.jsx';
import Icon from '../components/Icon.jsx';
import { useStaffAuth } from '../context/StaffAuthContext.jsx';
import {
  filterHeldItems,
  isLostReportCode,
  listHeldItems,
  receivedRangeError,
} from '../lib/staffItems.js';
import { staffLookupLostReport } from '../lib/lostReport.js';
import { manilaToday } from '../lib/cashReward.js';

/*
 * Items held by the signed-in office (US-31), mounted at /staff/items.
 *
 * The counter needs a way to find something already in its custody without
 * going through the public search or remembering an item URL. US-42 adds one
 * search box that filters those held items in place and, when the query looks
 * like a lost-report reference code, looks the report up through the existing
 * staff RPC. The list itself stays scoped to the office session.
 *
 * #239 adds "Received from" / "Received to" dates beside the search. Like the
 * text, they narrow the already loaded list as soon as they change, and they
 * live in page state rather than the URL, matching the search box.
 */
export default function StaffItems() {
  const headingRef = useRef(null);
  const searchRef = useRef(null);
  const { office } = useStaffAuth();
  const searchId = useId();
  const searchHintId = useId();
  const fromRef = useRef(null);
  const fromId = useId();
  const toId = useId();
  const datesHintId = useId();
  const datesErrorId = useId();
  const highValueId = useId();

  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [lostLookupCode, setLostLookupCode] = useState('');
  const [lostReport, setLostReport] = useState(null);
  const [lostStatus, setLostStatus] = useState('idle');
  const [lostError, setLostError] = useState('');
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [closePrefill, setClosePrefill] = useState(null);
  // US-44: both close paths share one list of just-closed references, so a
  // report closed in the queue disappears from it and one closed through the
  // lookup panel stops showing as open in the queue without a reload.
  const [closedRefs, setClosedRefs] = useState([]);

  function handleReportClosed(refCode) {
    setClosedRefs((list) =>
      list.includes(refCode) ? list : [...list, refCode],
    );
  }

  const [receivedFrom, setReceivedFrom] = useState('');
  const [receivedTo, setReceivedTo] = useState('');
  const [highValueOnly, setHighValueOnly] = useState(false);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!office) return undefined;

    const controller = new AbortController();
    let active = true;

    setItems(null);
    setLoadError('');

    listHeldItems({ officeId: office.id, signal: controller.signal })
      .then((rows) => {
        if (active) setItems(rows);
      })
      .catch((error) => {
        if (!active || error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[StaffItems]', error);
        setItems([]);
        setLoadError('We could not load your held items right now.');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [office, reloadKey]);

  // Debounce the network lookup. Held-item filtering stays instant because it
  // runs in the client against the already office-scoped rows. Only a complete
  // LR- code can ever trigger a lookup, so any other keystroke skips the timer
  // and clears the pending lookup immediately.
  useEffect(() => {
    const next = query.trim();
    if (!isLostReportCode(next)) {
      setDebouncedQuery('');
      return undefined;
    }

    const timer = setTimeout(() => setDebouncedQuery(next), 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!isLostReportCode(debouncedQuery)) {
      setLostLookupCode('');
      setLostReport(null);
      setLostStatus('idle');
      setLostError('');
      return undefined;
    }

    const controller = new AbortController();
    let active = true;

    setLostLookupCode(debouncedQuery);
    setLostReport(null);
    setLostError('');
    setLostStatus('loading');

    staffLookupLostReport({
      refCode: debouncedQuery,
      signal: controller.signal,
    })
      .then((report) => {
        if (!active) return;
        if (!report) {
          setLostStatus('not-found');
          return;
        }
        setLostReport(report);
        setLostStatus('found');
      })
      .catch((error) => {
        if (!active || error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[StaffItems]', error);
        setLostStatus('error');
        setLostError(
          error.message ?? 'We could not look up that report right now.',
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [debouncedQuery, lookupAttempt]);

  const cleanQuery = query.trim();
  const today = manilaToday();
  const rangeError = receivedRangeError(
    { from: receivedFrom, to: receivedTo },
    today,
  );
  // An invalid pair is shown as an error and not applied, so the list never
  // silently narrows to an impossible range.
  const appliedFrom = rangeError ? '' : receivedFrom;
  const appliedTo = rangeError ? '' : receivedTo;
  const heldMatches = useMemo(
    () =>
      filterHeldItems(
        items,
        cleanQuery,
        { from: appliedFrom, to: appliedTo },
        highValueOnly,
      ),
    [items, cleanQuery, appliedFrom, appliedTo, highValueOnly],
  );
  const hasDates = Boolean(receivedFrom || receivedTo);
  // Only the field the error is about is marked and described by it. A
  // reversed range is reported on "Received to", which its message names.
  const errorField =
    rangeError?.field === 'range' ? 'to' : (rangeError?.field ?? null);
  const fromInvalid = errorField === 'from';
  const toInvalid = errorField === 'to';
  const fromDescribedBy = fromInvalid
    ? `${datesHintId} ${datesErrorId}`
    : datesHintId;
  const toDescribedBy = toInvalid
    ? `${datesHintId} ${datesErrorId}`
    : datesHintId;
  const lostCode =
    isLostReportCode(cleanQuery) && lostLookupCode === cleanQuery;
  const loading = Boolean(office) && items === null;

  function clearSearch() {
    setQuery('');
    searchRef.current?.focus();
  }

  function clearDates() {
    setReceivedFrom('');
    setReceivedTo('');
    fromRef.current?.focus();
  }

  function openClosePanel(refCode) {
    setClosePrefill({ refCode });
  }

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <div className="shell">
        <SiteHeader />
        <main id="main" className="results">
          <Link className="back-link" to="/staff/intake">
            <Icon name="arrow_back" />
            Back to intake
          </Link>

          <div className="page-head">
            <h1 tabIndex={-1} ref={headingRef}>
              Items held at your office
            </h1>
            <p className="lead">
              Every item currently in your office&rsquo;s custody. Open one to
              transfer it to another counter or record its release.
            </p>
          </div>

          <h2 className="visually-hidden">Counter access</h2>
          <StaffGate
            title="Staff sign-in required"
            message="Your office's held items are only visible to a signed-in office login."
            deniedTitle="Counter logins only"
            deniedMessage="Items are listed against one office. Sign in with an office login to see its held items."
            from="/staff/items"
          >
            <>
              <StaffBar />

              <CashReminders reloadKey={reloadKey} />

              <form
                className="staff-search"
                role="search"
                aria-label="Dashboard search"
                onSubmit={(event) => event.preventDefault()}
                noValidate
              >
                <label className="field__label" htmlFor={searchId}>
                  Search held items and lost-report codes
                </label>
                <div className="search-inline__field staff-search__field">
                  <Icon
                    name="search"
                    className="search-inline__loupe"
                    size={18}
                    strokeWidth={1.5}
                  />
                  <input
                    id={searchId}
                    ref={searchRef}
                    className="search-inline__input"
                    type="search"
                    autoComplete="off"
                    enterKeyHint="search"
                    placeholder="Title, BS- reference, or LR- report code"
                    value={query}
                    aria-describedby={searchHintId}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className="icon-btn search-inline__clear"
                      onClick={clearSearch}
                      aria-label="Clear search"
                    >
                      <Icon name="close" size={18} strokeWidth={1.5} />
                    </button>
                  )}
                </div>
                <p className="field__hint" id={searchHintId}>
                  Filters held items by title, category or reference code. Enter
                  a complete LR- code to look up a lost report.
                </p>

                <div className="staff-search__dates">
                  <div className="field">
                    <label className="field__label" htmlFor={fromId}>
                      Received from
                    </label>
                    <input
                      id={fromId}
                      ref={fromRef}
                      className="field__control"
                      type="date"
                      value={receivedFrom}
                      max={today}
                      aria-invalid={fromInvalid || undefined}
                      aria-describedby={fromDescribedBy}
                      onChange={(event) => setReceivedFrom(event.target.value)}
                    />
                  </div>

                  <div className="field">
                    <label className="field__label" htmlFor={toId}>
                      Received to
                    </label>
                    <input
                      id={toId}
                      className="field__control"
                      type="date"
                      value={receivedTo}
                      min={receivedFrom || undefined}
                      max={today}
                      aria-invalid={toInvalid || undefined}
                      aria-describedby={toDescribedBy}
                      onChange={(event) => setReceivedTo(event.target.value)}
                    />
                  </div>

                  <div className="staff-search__date-actions">
                    <button
                      type="button"
                      className="btn btn--quiet"
                      onClick={clearDates}
                      disabled={!hasDates}
                    >
                      <Icon name="close" size={17} />
                      Clear dates
                    </button>
                  </div>
                </div>

                <p className="field__hint" id={datesHintId}>
                  Dates are when the item was received at your counter, by the
                  Asia/Manila calendar. Both ends are included.
                </p>

                <label
                  className="check-toggle staff-search__high-value"
                  htmlFor={highValueId}
                >
                  <input
                    id={highValueId}
                    type="checkbox"
                    checked={highValueOnly}
                    onChange={(event) =>
                      setHighValueOnly(event.target.checked)
                    }
                  />
                  High value cash only
                </label>

                <div aria-live="polite">
                  {rangeError && (
                    <p className="form-error" id={datesErrorId}>
                      <Icon name="error" size={18} />
                      {rangeError.message}
                    </p>
                  )}
                </div>
              </form>

              <StaffSearchResults
                officeName={office?.name}
                items={items}
                matches={heldMatches}
                query={cleanQuery}
                receivedFrom={appliedFrom}
                receivedTo={appliedTo}
                highValueOnly={highValueOnly}
                loading={loading}
                loadError={loadError}
                lostCode={lostCode}
                lostStatus={lostStatus}
                lostReport={lostReport}
                lostError={lostError}
                onRetryLoad={() => setReloadKey((key) => key + 1)}
                onRetryLookup={() => setLookupAttempt((attempt) => attempt + 1)}
                onOpenClosePanel={openClosePanel}
              />

              <CloseLostReportPanel
                prefill={closePrefill}
                closedRefs={closedRefs}
                onClosed={handleReportClosed}
              />

              <OpenLostReports
                closedRefs={closedRefs}
                onClosed={handleReportClosed}
              />
            </>
          </StaffGate>
        </main>
        <SiteFooter />
      </div>
    </>
  );
}
