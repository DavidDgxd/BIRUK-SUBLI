import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { listOffices } from '../lib/offices.js';
import {
  buildLoginHistoryCsv,
  clampLoginHistoryPage,
  fetchLoginHistory,
  formatManilaTime,
  LOGIN_HISTORY_PAGE_SIZE,
  LOGIN_HISTORY_RETENTION_DAYS,
  loginHistoryCsvFilename,
  pruneLoginHistory,
} from '../lib/loginHistory.js';

/*
 * Login history table and filters (US-37).
 *
 * Shared by /admin/login-history and the Login history tab on /admin/offices,
 * so the two views cannot drift. The list is newest first and every filter is
 * applied server-side. Admin rows have no office id (they belong to no office),
 * so choosing "Central admin" sends a role filter rather than an office filter;
 * this keeps older admin rows reachable beyond the first page.
 *
 * The list is one page of ten rows plus a total count. Retention is fixed at
 * 30 days, so the note explains the prune instead of offering a window picker.
 */

const ALL = '';
const CENTRAL_ADMIN = 'central_admin';

const EMPTY_FILTERS = {
  office: ALL,
  search: '',
  status: 'all',
  from: '',
  to: '',
};

export default function LoginHistoryPanel({ active = true }) {
  const [offices, setOffices] = useState([]);
  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [applied, setApplied] = useState(EMPTY_FILTERS);
  const [rows, setRows] = useState(null); // null while a load runs
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [loadError, setLoadError] = useState('');
  const [formError, setFormError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const lastTotal = useRef(0);
  const [confirmPrune, setConfirmPrune] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [pruneMessage, setPruneMessage] = useState('');
  const [pruneError, setPruneError] = useState(false);

  // The admin tabs keep this panel mounted but hidden, so it must not fetch
  // until its tab has actually been opened.
  const isActive = active;

  const officeId = useId();
  const searchId = useId();
  const statusId = useId();
  const fromId = useId();
  const toId = useId();
  const retentionId = useId();
  const exportNoteId = useId();

  // The office picker is a convenience; a failure leaves the account search and
  // the "All offices" option usable.
  useEffect(() => {
    if (!isActive) return undefined;
    const controller = new AbortController();
    let live = true;

    listOffices({ signal: controller.signal })
      .then((data) => {
        if (live) setOffices(data);
      })
      .catch((error) => {
        if (error.name === 'AbortError' || !live) return;
        if (import.meta.env.DEV) console.warn('[LoginHistoryPanel]', error);
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [isActive]);

  useEffect(() => {
    if (!isActive) return undefined;
    const controller = new AbortController();
    let live = true;
    const adminOnly = applied.office === CENTRAL_ADMIN;

    setRows(null);
    setLoadError('');

    fetchLoginHistory(
      {
        officeId: adminOnly ? null : applied.office || null,
        search: applied.search,
        status: applied.status,
        dateFrom: applied.from,
        dateTo: applied.to,
        role: adminOnly ? CENTRAL_ADMIN : null,
        page,
        pageSize: LOGIN_HISTORY_PAGE_SIZE,
      },
      { signal: controller.signal },
    )
      .then((data) => {
        if (!live) return;

        // An empty page usually means rows were pruned. Fall back to the last
        // known total and step back instead of showing a false empty state.
        if (data.rows.length === 0 && page > 1) {
          const fallbackTotal = data.totalCount || lastTotal.current;
          const lastPage = clampLoginHistoryPage(page, fallbackTotal);
          if (lastPage !== page) {
            setPage(lastPage);
            return;
          }
        }

        lastTotal.current = data.totalCount;
        setRows(data.rows);
        setTotalCount(data.totalCount);
      })
      .catch((error) => {
        if (!live || error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[LoginHistoryPanel]', error);
        setRows([]);
        setLoadError(
          error?.code === 'forbidden'
            ? 'This log is only available to the central admin.'
            : 'We could not load the login history right now.',
        );
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [isActive, applied, page, reloadKey]);

  function update(field, value) {
    setDraft((current) => ({ ...current, [field]: value }));
    if (formError) setFormError('');
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (draft.from && draft.to && draft.from > draft.to) {
      setFormError('The from date must be on or before the to date.');
      return;
    }
    setFormError('');
    // A new object, so re-applying the same values still refreshes the list.
    setApplied({ ...draft, search: draft.search.trim() });
    setPage(1);
  }

  function handleClear() {
    setDraft(EMPTY_FILTERS);
    setFormError('');
    setApplied({ ...EMPTY_FILTERS });
    setPage(1);
  }

  function handleExport() {
    if (!rows?.length) return;
    const url = URL.createObjectURL(
      new Blob([buildLoginHistoryCsv(rows)], { type: 'text/csv;charset=utf-8' }),
    );
    const link = Object.assign(document.createElement('a'), {
      href: url,
      download: loginHistoryCsvFilename(),
    });
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Firefox needs the download to start before the blob URL is revoked.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handlePrune() {
    if (!confirmPrune) return setConfirmPrune(true);
    setConfirmPrune(false); setPruning(true); setPruneError(false); setPruneMessage('');
    try {
      const deleted = await pruneLoginHistory();
      setPruneMessage(
        `Removed ${deleted} ${deleted === 1 ? 'row' : 'rows'} older than ${LOGIN_HISTORY_RETENTION_DAYS} days.`,
      );
      setPage(1);
      setReloadKey((key) => key + 1);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[LoginHistoryPanel]', error);
      setPruneError(true);
      setPruneMessage(
        error?.code === 'forbidden'
          ? 'Only the central admin can prune login history.'
          : 'We could not prune login history right now.',
      );
    } finally {
      setPruning(false);
    }
  }

  const lastPage = Math.max(1, Math.ceil(totalCount / LOGIN_HISTORY_PAGE_SIZE));
  const firstShown =
    totalCount === 0 ? 0 : (page - 1) * LOGIN_HISTORY_PAGE_SIZE + 1;
  const lastShown = Math.min(page * LOGIN_HISTORY_PAGE_SIZE, totalCount);

  return (
    <div className="login-history">
      <form
        className="login-history__filters"
        aria-label="Filter login history"
        onSubmit={handleSubmit}
        noValidate
      >
        <div className="field">
          <label className="field__label" htmlFor={officeId}>
            Office or account
          </label>
          <select
            id={officeId}
            className="field__control"
            value={draft.office}
            onChange={(event) => update('office', event.target.value)}
          >
            <option value={ALL}>All offices and accounts</option>
            <option value={CENTRAL_ADMIN}>Central admin</option>
            {offices.map((office) => (
              <option key={office.id} value={office.id}>
                {office.name}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field__label" htmlFor={searchId}>
            Account search
          </label>
          <input
            id={searchId}
            className="field__control"
            type="search"
            value={draft.search}
            placeholder="Office name or email"
            onChange={(event) => update('search', event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={statusId}>
            Status
          </label>
          <select
            id={statusId}
            className="field__control"
            value={draft.status}
            onChange={(event) => update('status', event.target.value)}
          >
            <option value="all">All</option>
            <option value="success">Success</option>
            <option value="failed">Failed</option>
          </select>
        </div>

        <div className="field">
          <label className="field__label" htmlFor={fromId}>
            From
          </label>
          <input
            id={fromId}
            className="field__control"
            type="date"
            value={draft.from}
            onChange={(event) => update('from', event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={toId}>
            To
          </label>
          <input
            id={toId}
            className="field__control"
            type="date"
            value={draft.to}
            onChange={(event) => update('to', event.target.value)}
          />
        </div>

        <div className="login-history__actions">
          <button type="submit" className="btn btn--primary">
            <Icon name="tune" />
            Apply filters
          </button>
          <button type="button" className="btn" onClick={handleClear}>
            Clear
          </button>
        </div>

        <p
          className={formError ? 'form-error' : 'visually-hidden'}
          aria-live="polite"
        >
          {formError && (
            <>
              <Icon name="error" />
              {formError}
            </>
          )}
        </p>
      </form>

      <div className="login-history__tools">
        <div className="login-history__export">
          <button
            type="button"
            className="btn"
            onClick={handleExport}
            disabled={!rows?.length}
            aria-describedby={exportNoteId}
          >
            <Icon name="download" /> Export this page
          </button>
          <p id={exportNoteId} className="login-history__note">
            Exports the rows on this page and the current filters, with times in UTC.
          </p>
        </div>

        <div className="login-history__retention">
          <p id={retentionId} className="login-history__note">
            Login history is kept for {LOGIN_HISTORY_RETENTION_DAYS} days. Older
            rows are removed automatically on the next sign-in.
          </p>
          <button
            type="button"
            className="btn btn--quiet"
            onClick={handlePrune}
            disabled={pruning}
            aria-describedby={retentionId}
          >
            <Icon name="delete" />
            {pruning ? 'Pruning…' : confirmPrune ? 'Confirm prune' : 'Prune expired rows'}
          </button>
          {confirmPrune && (
            <div className="login-history__confirm" role="alert">
              Delete rows older than {LOGIN_HISTORY_RETENTION_DAYS} days? This cannot be undone.
              <button type="button" className="btn btn--quiet" onClick={() => setConfirmPrune(false)}>Cancel</button>
            </div>
          )}
          {pruneMessage && (
            <p className={pruneError ? 'form-error' : 'login-history__feedback'} role={pruneError ? 'alert' : 'status'}>
              {pruneMessage}
            </p>
          )}
        </div>
      </div>

      {loadError ? (
        <section className="state state--error" role="alert">
          <h3 className="state__title">
            Could not load login history
          </h3>
          <p className="state__text">{loadError}</p>
          <div className="state__actions">
            <button
              type="button"
              className="btn"
              onClick={() => setReloadKey((key) => key + 1)}
            >
              <Icon name="refresh" />
              Try again
            </button>
          </div>
        </section>
      ) : rows === null ? (
        <p className="login-history__empty" role="status">
          Loading login history…
        </p>
      ) : rows.length === 0 ? (
        <p className="login-history__empty">
          No sign-in activity matches these filters.
        </p>
      ) : (
        <>
          <div className="login-history__table-wrap">
            <div
              className="login-history__table"
              role="table"
              aria-label="Login history, newest first"
            >
              <div className="login-history__head" role="rowgroup">
                <div className="login-history__row" role="row">
                  <div
                    role="columnheader"
                    className="login-history__cell login-history__when"
                  >
                    When
                  </div>
                  <div
                    role="columnheader"
                    className="login-history__cell login-history__account"
                  >
                    Office or account
                  </div>
                  <div
                    role="columnheader"
                    className="login-history__cell login-history__role"
                  >
                    Role
                  </div>
                  <div
                    role="columnheader"
                    className="login-history__cell login-history__status"
                  >
                    Status
                  </div>
                  <div
                    role="columnheader"
                    className="login-history__cell login-history__device"
                  >
                    Device
                  </div>
                </div>
              </div>
              <div className="login-history__body" role="rowgroup">
                {rows.map((row) => (
                  <div key={row.id} className="login-history__row" role="row">
                    <div
                      role="cell"
                      className="login-history__cell login-history__when"
                      data-label="When"
                    >
                      <time dateTime={row.occurredAt}>
                        {formatManilaTime(row.occurredAt)}
                      </time>
                    </div>
                    <div
                      role="rowheader"
                      className="login-history__cell login-history__account"
                    >
                      {row.accountLabel}
                    </div>
                    <div
                      role="cell"
                      className="login-history__cell login-history__role"
                      data-label="Role"
                    >
                      <span className={`login-badge login-badge--${row.role}`}>
                        {row.roleLabel}
                      </span>
                    </div>
                    <div
                      role="cell"
                      className="login-history__cell login-history__status"
                      data-label="Status"
                    >
                      <span className={`login-badge login-badge--${row.status}`}>
                        {row.statusLabel}
                      </span>
                      {row.failureLabel && (
                        <span className="login-history__reason">
                          {row.failureLabel}
                        </span>
                      )}
                    </div>
                    <div
                      role="cell"
                      className="login-history__cell login-history__device"
                      data-label="Device"
                    >
                      {row.deviceLabel}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <nav className="pager" aria-label="Login history pages">
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page <= 1}
            >
              <Icon name="arrow_back" size={17} />Previous
            </button>
            <span className="pager__status" role="status">
              Showing {firstShown}–{lastShown} of {totalCount} · Page {page} of {lastPage}
            </span>
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => setPage((current) => Math.min(lastPage, current + 1))}
              disabled={page >= lastPage}
            >
              Next<Icon name="arrow_forward" size={17} />
            </button>
          </nav>
        </>
      )}
    </div>
  );
}
