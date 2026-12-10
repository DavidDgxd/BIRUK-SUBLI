import { useEffect, useId, useRef } from 'react';
import Icon from './Icon.jsx';

/*
 * Narrowing controls for the public search results (US-20).
 *
 * The applied values live in the URL (`office`, `from`, `to`) so a filtered
 * result page can be refreshed or shared. The results page owns the draft
 * shown here, so the search bar can apply filters that were set but not yet
 * applied (#232); otherwise pressing Search would drop dates still on screen.
 */
export default function SearchFilters({
  offices,
  office,
  dateFrom,
  dateTo,
  draft,
  error,
  onDraftChange,
  onApply,
  onClear,
  focusToken = 0,
}) {
  const titleId = useId();
  const officeId = useId();
  const fromId = useId();
  const toId = useId();
  const hintId = useId();
  const errorId = useId();
  const fromRef = useRef(null);

  // The search bar asks for the date field when it blocks a search on an
  // impossible range, so the error is reached, not only announced.
  useEffect(() => {
    if (focusToken > 0) fromRef.current?.focus();
  }, [focusToken]);

  const hasApplied = Boolean(office || dateFrom || dateTo);
  const describedBy = error ? `${hintId} ${errorId}` : hintId;

  function update(field, value) {
    onDraftChange({ ...draft, [field]: value });
  }

  function handleSubmit(event) {
    event.preventDefault();
    onApply();
  }

  return (
    <section className="results-filters" aria-labelledby={titleId}>
      <h2 className="results-filters__title" id={titleId}>
        Filter results
      </h2>

      <form
        className="results-filters__form"
        aria-label="Filter search results"
        onSubmit={handleSubmit}
        noValidate
      >
        <div className="field">
          <label className="field__label" htmlFor={officeId}>
            Holding office
          </label>
          <select
            id={officeId}
            className="field__control field__control--select"
            value={draft.office}
            onChange={(event) => update('office', event.target.value)}
          >
            <option value="">All offices</option>
            {offices?.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field__label" htmlFor={fromId}>
            Received on or after
          </label>
          <input
            id={fromId}
            ref={fromRef}
            className="field__control"
            type="date"
            value={draft.dateFrom}
            max={draft.dateTo || undefined}
            onChange={(event) => update('dateFrom', event.target.value)}
            aria-describedby={describedBy}
            aria-invalid={error ? 'true' : undefined}
          />
        </div>

        <div className="field">
          <label className="field__label" htmlFor={toId}>
            Received on or before
          </label>
          <input
            id={toId}
            className="field__control"
            type="date"
            value={draft.dateTo}
            min={draft.dateFrom || undefined}
            onChange={(event) => update('dateTo', event.target.value)}
            aria-describedby={describedBy}
            aria-invalid={error ? 'true' : undefined}
          />
        </div>

        <div className="results-filters__actions">
          <button type="submit" className="btn btn--primary">
            <Icon name="tune" size={17} />
            Apply filters
          </button>
          <button
            type="button"
            className="btn btn--quiet"
            onClick={onClear}
            disabled={!hasApplied && !draft.office && !draft.dateFrom && !draft.dateTo}
          >
            <Icon name="close" size={17} />
            Clear filters
          </button>
        </div>
      </form>

      <p className="field__hint" id={hintId}>
        Dates refer to when the item was received at a counter.
      </p>

      <div aria-live="polite">
        {error && (
          <p className="form-error" id={errorId}>
            <Icon name="error" size={18} />
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
