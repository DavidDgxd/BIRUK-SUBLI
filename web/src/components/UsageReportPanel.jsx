import { useEffect, useId, useState } from 'react';
import Icon from './Icon.jsx';
import { listOffices } from '../lib/offices.js';
import {
  buildUsageReportCsv,
  defaultUsageRange,
  exportUsageReportPdf,
  fetchUsageReport,
  usageReportFilename,
  usageReportTable,
  USAGE_COLUMNS,
} from '../lib/usageReport.js';

/*
 * Usage report form, table and exports (US-30).
 *
 * The report runs once on open for this campus month, then again on each
 * submit. The screen table, CSV and PDF are all built by usageReportTable(),
 * and each export uses the range and scope of the report on screen, not
 * whatever has been typed into the form since.
 */

const ALL = '';

function downloadText(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement('a'), {
    href: url,
    download: filename,
  });
  link.click();
  // Firefox needs the URL alive until the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function UsageReportPanel() {
  const [offices, setOffices] = useState([]);
  const [draft, setDraft] = useState(() => ({
    ...defaultUsageRange(),
    office: ALL,
  }));
  const [applied, setApplied] = useState(draft);
  const [report, setReport] = useState(null); // null while a load runs
  const [loadError, setLoadError] = useState('');
  const [formError, setFormError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportError, setExportError] = useState('');

  const fromId = useId();
  const toId = useId();
  const officeId = useId();

  // The picker is a convenience: if it fails, "All offices" still works.
  useEffect(() => {
    const controller = new AbortController();
    listOffices({ signal: controller.signal })
      .then(setOffices)
      .catch((error) => {
        if (error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.warn('[UsageReportPanel]', error);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setReport(null);
    setLoadError('');
    setExportError('');

    fetchUsageReport(
      { from: applied.from, to: applied.to, officeId: applied.office },
      { signal: controller.signal },
    )
      .then((rows) => {
        if (live) setReport({ rows, generatedAt: new Date() });
      })
      .catch((error) => {
        if (!live || error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[UsageReportPanel]', error);
        setReport({ rows: [], generatedAt: new Date() });
        setLoadError(
          error?.code === 'forbidden'
            ? 'The usage report is only available to the central admin.'
            : error?.code === 'validation'
              ? 'Choose a start date on or before the end date.'
              : 'We could not load the usage report right now.',
        );
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [applied, reloadKey]);

  function update(field, value) {
    setDraft((current) => ({ ...current, [field]: value }));
    if (formError) setFormError('');
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (!draft.from || !draft.to) {
      setFormError('Choose both a start date and an end date.');
      return;
    }
    if (draft.from > draft.to) {
      setFormError('The start date must be on or before the end date.');
      return;
    }
    setFormError('');
    // A new object, so running the same range again still refreshes it.
    setApplied({ ...draft });
  }

  const scopeLabel =
    applied.office === ALL
      ? 'All offices'
      : offices.find((office) => office.id === applied.office)?.name ??
        report?.rows[0]?.officeName ??
        applied.office;

  const meta = report && {
    from: applied.from,
    to: applied.to,
    scopeLabel,
    generatedAt: report.generatedAt,
  };
  const ready = Boolean(report && !loadError && report.rows.length);
  const table = ready ? usageReportTable(report.rows) : null;

  function handleCsv() {
    if (!ready) return;
    downloadText(
      buildUsageReportCsv(report.rows, meta),
      usageReportFilename(meta, 'csv'),
      'text/csv;charset=utf-8',
    );
  }

  async function handlePdf() {
    if (!ready || exportingPdf) return;
    setExportingPdf(true);
    setExportError('');
    try {
      await exportUsageReportPdf(report.rows, meta);
    } catch (error) {
      if (import.meta.env.DEV) console.error('[UsageReportPanel]', error);
      setExportError('We could not create the PDF. The CSV export still works.');
    } finally {
      setExportingPdf(false);
    }
  }

  return (
    <div className="usage-report">
      <form
        className="usage-report__filters"
        aria-label="Usage report range"
        onSubmit={handleSubmit}
        noValidate
      >
        <div className="field">
          <label className="field__label" htmlFor={fromId}>
            From
          </label>
          <input
            id={fromId}
            className="field__control"
            type="date"
            value={draft.from}
            aria-invalid={Boolean(formError) || undefined}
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
            aria-invalid={Boolean(formError) || undefined}
            onChange={(event) => update('to', event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={officeId}>
            Offices
          </label>
          <select
            id={officeId}
            className="field__control"
            value={draft.office}
            onChange={(event) => update('office', event.target.value)}
          >
            <option value={ALL}>All offices</option>
            {offices.map((office) => (
              <option key={office.id} value={office.id}>
                {office.name}
              </option>
            ))}
          </select>
        </div>

        <div className="usage-report__actions">
          <button type="submit" className="btn btn--primary">
            <Icon name="dashboard" />
            Run report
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

      <div className="usage-report__tools">
        <p className="usage-report__scope" aria-live="polite">
          {report === null
            ? 'Loading the usage report…'
            : ready
              ? `${scopeLabel}, ${applied.from} to ${applied.to} (Asia/Manila). Held now is the count when the report ran.`
              : ''}
        </p>
        <div className="usage-report__exports">
          <button type="button" className="btn" onClick={handleCsv} disabled={!ready}>
            <Icon name="download" />
            Export CSV
          </button>
          <button
            type="button"
            className="btn"
            onClick={handlePdf}
            disabled={!ready || exportingPdf}
          >
            <Icon name="description" />
            {exportingPdf ? 'Preparing PDF…' : 'Export PDF'}
          </button>
        </div>
        {exportError && (
          <p className="form-error usage-report__export-error" role="alert">
            <Icon name="error" />
            {exportError}
          </p>
        )}
      </div>

      {loadError ? (
        <section className="state state--error" role="alert">
          <h2 className="state__title">Could not load the usage report</h2>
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
      ) : report === null ? null : !ready ? (
        <p className="usage-report__empty">No offices match this report.</p>
      ) : (
        <div className="usage-report__table-wrap">
          <div
            className="usage-report__table"
            role="table"
            aria-label={`Usage per office, ${applied.from} to ${applied.to}`}
          >
            <div className="usage-report__head" role="rowgroup">
              <div className="usage-report__row" role="row">
                {table.head.map((label) => (
                  <div key={label} role="columnheader" className="usage-report__cell">
                    {label}
                  </div>
                ))}
              </div>
            </div>
            <div className="usage-report__body" role="rowgroup">
              {[...table.body, table.foot].map((cells, index) => {
                const total = index === table.body.length;
                return (
                  <div
                    key={total ? 'total' : report.rows[index].officeId}
                    className={`usage-report__row${total ? ' usage-report__row--total' : ''}`}
                    role="row"
                  >
                    {cells.map((value, column) =>
                      column === 0 ? (
                        <div
                          key={USAGE_COLUMNS[column][0]}
                          role="rowheader"
                          className="usage-report__cell usage-report__office"
                        >
                          {total ? 'All offices total' : value}
                        </div>
                      ) : (
                        <div
                          key={USAGE_COLUMNS[column][0]}
                          role="cell"
                          className="usage-report__cell usage-report__count"
                          data-label={table.head[column]}
                        >
                          {value}
                        </div>
                      ),
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
