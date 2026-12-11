import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import FieldLabel from './FieldLabel.jsx';
import CloseReasonFieldset from './CloseReasonFieldset.jsx';
import {
  staffCloseLostReport,
  staffLookupLostReport,
} from '../lib/lostReport.js';

export function formatDate(value) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/**
 * A Postgres `time` comes back as "HH:MM:SS". Show a 12-hour clock
 * ("2:30 pm"); the report is filed in Philippine time, the counter's own.
 * Build the digits directly: the ICU bundled with Node 20 formats en-GB
 * midnight and noon as "0:05 am" / "0:00 pm" instead of "12:05 am" / "12:00 pm".
 */
export function formatTime(value) {
  const match = /^(\d{2}):(\d{2})(?::\d\d(?:\.\d+)?)?$/.exec(value ?? '');
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  // A Postgres time is 00:00–23:59. Reject the rest rather than roll
  // "24:60" into a different clock reading.
  if (hours > 23 || minutes > 59) return null;
  const suffix = hours < 12 ? 'am' : 'pm';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

/*
 * Counter closure for a citizen who brings or quotes their reference code.
 *
 * The officer enters the reference code printed on the citizen's receipt and
 * can close an open report for them. The RPC re-checks that the caller is a
 * signed-in active office (or the central admin); this panel is only a
 * convenience, never the security boundary.
 *
 * Lookup returns no contact details, and the closure always needs an explicit
 * confirmation click.
 */
export default function CloseLostReportPanel({
  prefill = null,
  closedRefs = [],
  onClosed,
}) {
  const [refCode, setRefCode] = useState('');
  const [report, setReport] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | looking | found | not-found | error
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const controllerRef = useRef(null);
  const sectionRef = useRef(null);
  const inputRef = useRef(null);
  const firstReasonRef = useRef(null);
  const closedNoticeRef = useRef(null);
  const closedByThisPanelRef = useRef(false);
  const headingId = useId();
  const refId = useId();
  const errorId = useId();
  const reasonName = useId();
  const noteId = useId();

  // US-42: a dashboard search result can hand its ref code to this existing
  // counter action. Prefill and focus only — closing still needs the officer's
  // own Look Up and confirmation clicks.
  useEffect(() => {
    if (!prefill?.refCode) return;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setRefCode(prefill.refCode);
    setReport(null);
    setConfirming(false);
    setReason('');
    setNote('');
    setError('');
    setStatus('idle');
    inputRef.current?.focus();
    sectionRef.current?.scrollIntoView?.({
      behavior: 'smooth',
      block: 'start',
    });
  }, [prefill]);

  useEffect(() => {
    if (confirming) firstReasonRef.current?.focus();
  }, [confirming]);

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

  async function handleClose() {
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
      setStatus('found');
      closedByThisPanelRef.current = true;
      onClosed?.(closed.refCode);
    } catch (closeError) {
      if (import.meta.env.DEV)
        console.error('[CloseLostReportPanel]', closeError);
      setStatus('error');
      setError(
        closeError.message ?? 'We could not close that report right now.',
      );
    }
  }

  const looking = status === 'looking';
  // A close from the queue reaches this panel through closedRefs, so a report
  // still held in the panel does not keep reading as open after another counter
  // closed it.
  const closed =
    report?.status === 'closed' ||
    Boolean(report && closedRefs.includes(report.refCode));
  const displayStatus = closed ? 'closed' : report?.status;
  const reportOpen = report?.status === 'open' && !closed;
  const dateLost = formatDate(report?.dateLost);
  const timeLost = formatTime(report?.timeLost);

  // Closing unmounts the confirm form, so the status message takes focus
  // rather than letting it fall to the body. Only when this panel closed it.
  useEffect(() => {
    if (!closed || !closedByThisPanelRef.current) return;
    closedByThisPanelRef.current = false;
    closedNoticeRef.current?.focus();
  }, [closed]);

  return (
    <section
      className="counter-close"
      ref={sectionRef}
      aria-labelledby={headingId}
      aria-describedby={`${headingId}-hint`}
    >
      <div className="counter-close__head">
        <h2 className="counter-close__title" id={headingId}>
          Close Lost Report (Counter Lookup)
        </h2>
      </div>
      <p className="counter-close__hint" id={`${headingId}-hint`}>
        When a student or visitor brings or quotes their reference code and
        needs their lost report closed, look it up here and close it for them.
      </p>

      <form
        className="counter-close__form"
        aria-label="Look up a lost report by reference code"
        onSubmit={handleLookup}
        noValidate
      >
        <div className="field">
          <FieldLabel htmlFor={refId} required>
            Student or visitor reference code
          </FieldLabel>
          <input
            id={refId}
            ref={inputRef}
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
              {timeLost && (
                <div className="receipt-details__row">
                  <dt>Time lost</dt>
                  <dd>{timeLost}</dd>
                </div>
              )}
              <div className="receipt-details__row">
                <dt>Status</dt>
                <dd>
                  <span className="counter-close__status">{displayStatus}</span>
                </dd>
              </div>
            </dl>

            {reportOpen && !confirming && (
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

            {reportOpen && confirming && (
              <div
                className="counter-close__confirm"
                role="group"
                aria-label="Confirm closing this lost report"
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
                  firstRef={firstReasonRef}
                />
                <div className="counter-close__actions">
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={handleClose}
                    disabled={looking}
                  >
                    <Icon name="check" />
                    {looking ? 'Closing…' : 'Yes, close report'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--quiet"
                    onClick={() => {
                      setConfirming(false);
                      setReason('');
                      setNote('');
                    }}
                    disabled={looking}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {closed && (
              <p
                className="counter-close__closed"
                role="status"
                tabIndex={-1}
                ref={closedNoticeRef}
              >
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
  );
}
