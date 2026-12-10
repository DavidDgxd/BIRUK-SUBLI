import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import CloseReasonFieldset from './CloseReasonFieldset.jsx';
import {
  fetchOpenLostReports,
  staffCloseLostReport,
} from '../lib/lostReport.js';

function formatLostDate(value) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function formatFiledDate(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/*
 * The citywide queue of still-open lost reports (US-44).
 *
 * Every active office sees the same list, newest first, so a report filed near
 * one counter can be closed at another. Spam, duplicates and mismatched reports
 * are closed here with a reason, which stops them flagging at intake.
 *
 * The RPC re-checks that the caller is a signed-in active office (or the central
 * admin) and projects no contact details and no close key. This component is a
 * convenience, never the security boundary.
 */
export default function OpenLostReports({ closedRefs = [], onClosed }) {
  const headingId = useId();
  const reasonName = useId();
  const noteId = useId();
  const closeErrorId = useId();
  const firstReasonRef = useRef(null);

  const [reports, setReports] = useState(null);
  const [listError, setListError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [closingId, setClosingId] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [closingBusy, setClosingBusy] = useState(false);
  const [closeError, setCloseError] = useState('');
  const [notice, setNotice] = useState('');
  const noticeRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setReports(null);
    setListError('');

    fetchOpenLostReports({ signal: controller.signal })
      .then((rows) => {
        if (active) setReports(rows);
      })
      .catch((loadError) => {
        if (!active || loadError.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[OpenLostReports]', loadError);
        setReports([]);
        setListError(
          'We could not load the open lost reports right now. Try again.',
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadKey]);

  useEffect(() => {
    if (closingId) firstReasonRef.current?.focus();
  }, [closingId]);

  // The close button unmounts with the row, so move focus to the status region
  // rather than letting it fall to the body.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  function removeFromQueue(refCode) {
    setReports((rows) => (rows ?? []).filter((row) => row.refCode !== refCode));
  }

  function resetClosing() {
    setClosingId('');
    setReason('');
    setNote('');
    setCloseError('');
  }

  function startClosing(id) {
    setNotice('');
    setCloseError('');
    setReason('');
    setNote('');
    setClosingId(id);
  }

  async function handleClose(event) {
    event.preventDefault();
    if (!closingId || closingBusy) return;

    const target = reports?.find((row) => row.id === closingId);
    if (!target) return;

    setCloseError('');
    setClosingBusy(true);

    try {
      const closed = await staffCloseLostReport({
        refCode: target.refCode,
        reason,
        note,
      });
      removeFromQueue(closed.refCode);
      // The RPC is idempotent, so a row another counter already closed returns
      // the existing closure; a neutral notice avoids claiming this reason was
      // the one stored.
      setNotice(`Report ${closed.refCode} closed.`);
      onClosed?.(closed.refCode);
      resetClosing();
    } catch (closeErrorValue) {
      if (import.meta.env.DEV)
        console.error('[OpenLostReports]', closeErrorValue);
      setCloseError(
        closeErrorValue.message ?? 'We could not close that report right now.',
      );
    } finally {
      setClosingBusy(false);
    }
  }

  const loading = reports === null;
  // A close through the lookup panel reaches this queue through closedRefs, so
  // its row goes away without waiting for a reload.
  const closed = new Set(closedRefs);
  const visibleReports = (reports ?? []).filter(
    (row) => !closed.has(row.refCode),
  );

  return (
    <section className="lost-reports" aria-labelledby={headingId}>
      <div className="lost-reports__head">
        <h2 className="lost-reports__title" id={headingId}>
          Open lost reports
        </h2>
        <p className="lost-reports__hint">
          Every report still open across all counters, newest first. Close spam,
          duplicates and reports whose item was already claimed so they stop
          flagging at intake.
        </p>
      </div>

      <p
        className="lost-reports__notice"
        role="status"
        tabIndex={-1}
        ref={noticeRef}
      >
        {notice}
      </p>

      {listError ? (
        <section className="state state--error" role="alert">
          <h3 className="state__title">Could not load open lost reports</h3>
          <p className="state__text">{listError}</p>
          <div className="state__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => setReloadKey((key) => key + 1)}
            >
              <Icon name="refresh" />
              Try again
            </button>
          </div>
        </section>
      ) : loading ? (
        <p className="loading" role="status">
          <Icon name="hourglass_top" className="icon--pulse" />
          Loading open lost reports…
        </p>
      ) : visibleReports.length === 0 ? (
        <section className="state" role="status">
          <h3 className="state__title">No open lost reports</h3>
          <p className="state__text">
            Reports filed by students and visitors appear here until they are
            closed.
          </p>
        </section>
      ) : (
        <>
          <p className="results__count" role="status">
            {visibleReports.length} open{' '}
            {visibleReports.length === 1 ? 'report' : 'reports'}
          </p>
          <ul className="lost-reports__list">
            {visibleReports.map((report) => {
              const isClosing = closingId === report.id;
              return (
                <li className="lost-report" key={report.id}>
                  <div className="lost-report__row">
                    {report.imageUrl && (
                      <img
                        className="lost-report__photo"
                        src={report.imageUrl}
                        alt=""
                        width="64"
                        height="64"
                        loading="lazy"
                      />
                    )}
                    <div className="lost-report__body">
                      <h3 className="lost-report__ref">
                        <span className="visually-hidden">Reference code </span>
                        {report.refCode}
                      </h3>
                      <p className="lost-report__description">
                        {report.description}
                      </p>
                      <dl className="lost-report__facts">
                        <div>
                          <dt>Date lost</dt>
                          <dd>
                            {formatLostDate(report.dateLost) ?? 'Not recorded'}
                          </dd>
                        </div>
                        <div>
                          <dt>Area</dt>
                          <dd>{report.areaRoute}</dd>
                        </div>
                        <div>
                          <dt>Filed</dt>
                          <dd>
                            {formatFiledDate(report.filedAt) ?? 'Not recorded'}
                          </dd>
                        </div>
                      </dl>
                    </div>
                    {!isClosing && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => startClosing(report.id)}
                        aria-label={`Close report ${report.refCode}`}
                      >
                        <Icon name="check_circle" />
                        Close report
                      </button>
                    )}
                  </div>

                  {isClosing && (
                    <form
                      className="lost-report__close"
                      aria-label={`Close report ${report.refCode}`}
                      onSubmit={handleClose}
                      noValidate
                    >
                      <CloseReasonFieldset
                        name={`${reasonName}-${report.id}`}
                        reason={reason}
                        note={note}
                        noteId={`${noteId}-${report.id}`}
                        onReason={setReason}
                        onNote={setNote}
                        firstRef={firstReasonRef}
                      />
                      {closeError && (
                        <p
                          className="form-error"
                          id={closeErrorId}
                          role="alert"
                        >
                          <Icon name="error" />
                          {closeError}
                        </p>
                      )}
                      <div className="lost-report__actions">
                        <button
                          type="submit"
                          className="btn btn--primary"
                          disabled={closingBusy}
                        >
                          <Icon name="check" />
                          {closingBusy ? 'Closing…' : 'Close report'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--quiet"
                          onClick={resetClosing}
                          disabled={closingBusy}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
