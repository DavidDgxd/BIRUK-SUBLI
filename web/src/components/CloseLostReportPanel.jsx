import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import FieldLabel from './FieldLabel.jsx';
import {
  CLOSE_NOTE_MAX_LENGTH,
  LOST_REPORT_CLOSE_REASONS,
  fetchOpenLostReports,
  staffCloseLostReport,
  staffLookupLostReport,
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

/** The human label for a saved reason id, for the confirmation message. */
function reasonLabel(id) {
  return (
    LOST_REPORT_CLOSE_REASONS.find((reason) => reason.id === id)?.label ?? id
  );
}

/*
 * Counter review of lost reports (US-33 lookup, US-44 queue).
 *
 * Two jobs sit here. The lookup finds one report by the reference code on a
 * student's receipt, for when they lost the private close link. The queue shows
 * every still-open report across all counters, newest first, so spam,
 * duplicates and mismatched reports can be closed before they keep flagging at
 * intake. Both close paths record a reason.
 *
 * The RPCs re-check that the caller is a signed-in active office (or the
 * central admin); this component is a convenience, never the security
 * boundary. Neither projection includes contact details or close_key.
 */
export default function CloseLostReportPanel() {
  const headingId = useId();
  const listHeadingId = useId();
  const lookupRefId = useId();
  const errorId = useId();
  const reasonName = useId();
  const noteId = useId();
  const closeErrorId = useId();
  const firstReasonRef = useRef(null);

  const [refCode, setRefCode] = useState('');
  const [report, setReport] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | looking | found | not-found | error
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const controllerRef = useRef(null);

  const [openReports, setOpenReports] = useState(null);
  const [listError, setListError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [closingId, setClosingId] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [closingBusy, setClosingBusy] = useState(false);
  const [closeError, setCloseError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setOpenReports(null);
    setListError('');

    fetchOpenLostReports({ signal: controller.signal })
      .then((rows) => {
        if (active) setOpenReports(rows);
      })
      .catch((loadError) => {
        if (!active || loadError.name === 'AbortError') return;
        if (import.meta.env.DEV)
          console.error('[CloseLostReportPanel]', loadError);
        setOpenReports([]);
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

  async function handleLookup(event) {
    event.preventDefault();
    if (status === 'looking') return;

    const cleanRef = refCode.trim();
    setError('');
    setConfirming(false);

    if (!cleanRef) {
      setReport(null);
      setStatus('not-found');
      return;
    }

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setReport(null);
    setStatus('looking');

    try {
      const found = await staffLookupLostReport({
        refCode: cleanRef,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!found) {
        setStatus('not-found');
        return;
      }
      setReport(found);
      setStatus('found');
    } catch (lookupError) {
      if (controller.signal.aborted || lookupError.name === 'AbortError')
        return;
      if (import.meta.env.DEV)
        console.error('[CloseLostReportPanel]', lookupError);
      setStatus('error');
      setError(
        lookupError.message ?? 'We could not look up that report right now.',
      );
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }

  async function handleCloseLookupReport(event) {
    event.preventDefault();
    if (!report || status === 'looking') return;

    setError('');
    setStatus('looking');

    try {
      const closed = await staffCloseLostReport({
        refCode: report.refCode,
        reason,
        note,
      });
      setReport((current) => ({
        ...current,
        status: closed.status,
        closedAt: closed.closedAt,
      }));
      setConfirming(false);
      setReason('');
      setNote('');
      setNotice(`Report ${closed.refCode} closed.`);
      setStatus('found');
      removeFromQueue(closed.refCode);
    } catch (closeErrorValue) {
      if (import.meta.env.DEV)
        console.error('[CloseLostReportPanel]', closeErrorValue);
      setStatus('error');
      setError(
        closeErrorValue.message ?? 'We could not close that report right now.',
      );
    }
  }

  async function handleQueueClose(event) {
    event.preventDefault();
    if (!closingId || closingBusy) return;

    const target = openReports?.find((row) => row.id === closingId);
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
      setNotice(
        `Report ${closed.refCode} closed as ${reasonLabel(reason).toLowerCase()}.`,
      );
      resetClosing();
    } catch (closeErrorValue) {
      if (import.meta.env.DEV)
        console.error('[CloseLostReportPanel]', closeErrorValue);
      setCloseError(
        closeErrorValue.message ?? 'We could not close that report right now.',
      );
    } finally {
      setClosingBusy(false);
    }
  }

  function removeFromQueue(refCodeToRemove) {
    setOpenReports((rows) =>
      (rows ?? []).filter((row) => row.refCode !== refCodeToRemove),
    );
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

  const looking = status === 'looking';
  const closed = report?.status === 'closed';
  const dateLost = formatLostDate(report?.dateLost);
  const listLoading = openReports === null;

  return (
    <>
      <section
        className="counter-close"
        aria-labelledby={headingId}
        aria-describedby={`${headingId}-hint`}
      >
        <div className="counter-close__head">
          <h2 className="counter-close__title" id={headingId}>
            Find a lost report by reference code
          </h2>
        </div>
        <p className="counter-close__hint" id={`${headingId}-hint`}>
          If a student or visitor has their reference code but lost the private
          close link, look the report up here and close it for them.
        </p>

        <form
          className="counter-close__form"
          aria-label="Look up a lost report by reference code"
          onSubmit={handleLookup}
          noValidate
        >
          <div className="field">
            <FieldLabel htmlFor={lookupRefId} required>
              Student or visitor reference code
            </FieldLabel>
            <input
              id={lookupRefId}
              className="field__control field__control--mono"
              type="text"
              autoComplete="off"
              spellCheck="false"
              placeholder="LR-0100"
              required
              value={refCode}
              aria-invalid={status === 'not-found' ? 'true' : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setRefCode(event.target.value);
                if (status === 'not-found' || status === 'error') {
                  setStatus('idle');
                  setError('');
                }
              }}
            />
          </div>
          <button type="submit" className="btn" disabled={looking}>
            <Icon name="search" />
            {looking ? 'Looking up…' : 'Look Up'}
          </button>
        </form>

        <div aria-live="polite">
          {status === 'not-found' && (
            <p className="counter-close__empty" role="status">
              <Icon name="info" />
              No lost report found for that reference code.
            </p>
          )}

          {status === 'error' && error && (
            <p className="form-error" id={errorId} role="alert">
              <Icon name="error" />
              {error}
            </p>
          )}

          {report && (
            <div className="counter-close__report">
              <dl className="receipt-details">
                <div className="receipt-details__row">
                  <dt>Reference code</dt>
                  <dd className="counter-close__ref">{report.refCode}</dd>
                </div>
                <div className="receipt-details__row">
                  <dt>Description</dt>
                  <dd>{report.description}</dd>
                </div>
                <div className="receipt-details__row">
                  <dt>Lost at</dt>
                  <dd>{report.areaRoute}</dd>
                </div>
                {dateLost && (
                  <div className="receipt-details__row">
                    <dt>Date lost</dt>
                    <dd>{dateLost}</dd>
                  </div>
                )}
                <div className="receipt-details__row">
                  <dt>Status</dt>
                  <dd>
                    <span className="counter-close__status">
                      {report.status}
                    </span>
                  </dd>
                </div>
              </dl>

              {report.status === 'open' && !confirming && (
                <div className="counter-close__actions">
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => {
                      setReason('');
                      setNote('');
                      setConfirming(true);
                    }}
                    disabled={looking}
                  >
                    <Icon name="check_circle" />
                    Close Report
                  </button>
                </div>
              )}

              {report.status === 'open' && confirming && (
                <form
                  className="counter-close__confirm"
                  aria-label="Confirm closing this lost report"
                  onSubmit={handleCloseLookupReport}
                  noValidate
                >
                  <p>
                    Close this report for the student or visitor? Offices will
                    stop matching new items against it.
                  </p>
                  <CloseReasonFieldset
                    name={`${reasonName}-lookup`}
                    reason={reason}
                    note={note}
                    noteId={`${noteId}-lookup`}
                    onReason={setReason}
                    onNote={setNote}
                  />
                  <div className="counter-close__actions">
                    <button
                      type="submit"
                      className="btn btn--primary"
                      disabled={looking}
                    >
                      <Icon name="check" />
                      {looking ? 'Closing…' : 'Yes, close report'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--quiet"
                      onClick={() => setConfirming(false)}
                      disabled={looking}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {closed && (
                <p className="counter-close__closed" role="status">
                  <Icon name="check_circle" />
                  Report closed. Offices will no longer match or contact the
                  student or visitor about it.
                </p>
              )}

              {!closed && report.status !== 'open' && (
                <p className="counter-close__closed" role="status">
                  <Icon name="info" />
                  This report is {report.status}; there is nothing to close.
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="lost-reports" aria-labelledby={listHeadingId}>
        <div className="lost-reports__head">
          <h2 className="lost-reports__title" id={listHeadingId}>
            Open lost reports
          </h2>
          <p className="lost-reports__hint">
            Every report still open across all counters, newest first. Close
            spam, duplicates and reports whose item was already claimed so they
            stop flagging at intake.
          </p>
        </div>

        <p className="lost-reports__notice" role="status">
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
        ) : listLoading ? (
          <p className="loading" role="status">
            <Icon name="hourglass_top" className="icon--pulse" />
            Loading open lost reports…
          </p>
        ) : openReports.length === 0 ? (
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
              {openReports.length} open{' '}
              {openReports.length === 1 ? 'report' : 'reports'}
            </p>
            <ul className="lost-reports__list">
              {openReports.map((openReport) => {
                const isClosing = closingId === openReport.id;
                return (
                  <li className="lost-report" key={openReport.id}>
                    <div className="lost-report__row">
                      {openReport.imageUrl && (
                        <img
                          className="lost-report__photo"
                          src={openReport.imageUrl}
                          alt=""
                          width="64"
                          height="64"
                          loading="lazy"
                        />
                      )}
                      <div className="lost-report__body">
                        <h3 className="lost-report__ref">
                          <span className="visually-hidden">
                            Reference code{' '}
                          </span>
                          {openReport.refCode}
                        </h3>
                        <p className="lost-report__description">
                          {openReport.description}
                        </p>
                        <dl className="lost-report__facts">
                          <div>
                            <dt>Date lost</dt>
                            <dd>
                              {formatLostDate(openReport.dateLost) ??
                                'Not recorded'}
                            </dd>
                          </div>
                          <div>
                            <dt>Area</dt>
                            <dd>{openReport.areaRoute}</dd>
                          </div>
                          <div>
                            <dt>Filed</dt>
                            <dd>
                              {formatFiledDate(openReport.filedAt) ??
                                'Not recorded'}
                            </dd>
                          </div>
                        </dl>
                      </div>
                      {!isClosing && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => startClosing(openReport.id)}
                          aria-label={`Close report ${openReport.refCode}`}
                        >
                          <Icon name="check_circle" />
                          Close report
                        </button>
                      )}
                    </div>

                    {isClosing && (
                      <form
                        className="lost-report__close"
                        aria-label={`Close report ${openReport.refCode}`}
                        onSubmit={handleQueueClose}
                        noValidate
                      >
                        <CloseReasonFieldset
                          name={`${reasonName}-${openReport.id}`}
                          reason={reason}
                          note={note}
                          noteId={`${noteId}-${openReport.id}`}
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
    </>
  );
}

/**
 * The shared reason picker for both close paths. `other` reveals the note the
 * RPC requires, and the note is capped at the column's 280 characters.
 */
function CloseReasonFieldset({
  name,
  reason,
  note,
  noteId,
  onReason,
  onNote,
  firstRef,
}) {
  return (
    <fieldset className="close-reason">
      <legend className="close-reason__legend">
        Why is this report closing?
      </legend>
      <div className="close-reason__options">
        {LOST_REPORT_CLOSE_REASONS.map((option, index) => (
          <label
            className="close-reason__option"
            key={option.id}
            htmlFor={`${name}-${option.id}`}
          >
            <input
              ref={index === 0 ? firstRef : undefined}
              id={`${name}-${option.id}`}
              type="radio"
              name={name}
              value={option.id}
              checked={reason === option.id}
              onChange={(event) => onReason(event.target.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>

      {reason === 'other' && (
        <div className="field close-reason__note">
          <FieldLabel htmlFor={noteId} required>
            Note
          </FieldLabel>
          <textarea
            id={noteId}
            className="field__control"
            rows={2}
            maxLength={CLOSE_NOTE_MAX_LENGTH}
            value={note}
            aria-describedby={`${noteId}-hint`}
            onChange={(event) => onNote(event.target.value)}
          />
          <p className="field__hint" id={`${noteId}-hint`}>
            A short reason the next officer can understand, up to{' '}
            {CLOSE_NOTE_MAX_LENGTH} characters.
          </p>
        </div>
      )}
    </fieldset>
  );
}
