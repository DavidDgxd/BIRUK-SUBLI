import { useId } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';

function formatReceivedDate(value) {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function HeldItemRow({ item }) {
  const received = formatReceivedDate(item.date_received);

  return (
    <li>
      <Link className="staff-item" to={`/items/${item.id}`}>
        <span className="staff-item__body">
          <span className="staff-item__title">{item.title}</span>
          <span className="staff-item__meta">
            <span className="staff-item__ref">{item.ref_code}</span>
            {item.category && <span>{item.category}</span>}
            {received && <span>Received {received}</span>}
          </span>
          {item.storage_location && (
            <span className="staff-item__storage">
              <Icon name="inventory_2" size={16} />
              {item.storage_location}
            </span>
          )}
          {item.description?.trim() && (
            <span className="staff-item__notes">
              <Icon name="lock" size={16} />
              <span>
                <span className="visually-hidden">Private notes: </span>
                {item.description.trim()}
              </span>
            </span>
          )}
        </span>
        <Icon
          name="chevron_right"
          className="staff-item__chevron"
          size={18}
        />
      </Link>
    </li>
  );
}

function HeldItemsList({ items, officeName, query }) {
  const label = query
    ? `Held items matching ${query}`
    : `Items held at ${officeName ?? 'your office'}`;

  return (
    <section className="staff-items" aria-label={label}>
      <p className="results__count" role="status">
        {query
          ? `${items.length} held ${items.length === 1 ? 'item' : 'items'} matching “${query}”`
          : `${items.length} held ${items.length === 1 ? 'item' : 'items'}`}
      </p>
      <ul className="staff-items__list">
        {items.map((item) => (
          <HeldItemRow key={item.id} item={item} />
        ))}
      </ul>
    </section>
  );
}

/**
 * Presentational part of the staff dashboard (US-42). Keeping every state here
 * makes the loading / error / empty / no-match / lost-report branches explicit
 * and lets the page own the data fetching, debouncing and aborting.
 */
export default function StaffSearchResults({
  officeName,
  items,
  matches = [],
  query = '',
  loading = false,
  loadError = '',
  lostCode = false,
  lostStatus = 'idle',
  lostReport = null,
  lostError = '',
  onRetryLoad,
  onRetryLookup,
  onOpenClosePanel,
}) {
  const lostHeadingId = useId();
  const cleanQuery = query.trim();
  const hasQuery = cleanQuery.length > 0;
  const lostBusy = lostCode && (lostStatus === 'idle' || lostStatus === 'loading');
  const lostFound = lostCode && lostStatus === 'found' && lostReport;
  const showNoMatch =
    hasQuery &&
    !loading &&
    !loadError &&
    matches.length === 0 &&
    !lostBusy &&
    !lostFound &&
    !lostCode;

  return (
    <>
      {loadError && (
        <section className="state state--error" role="alert">
          <h3 className="state__title">Could not load held items</h3>
          <p className="state__text">{loadError}</p>
          <div className="state__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={onRetryLoad}
            >
              <Icon name="refresh" />
              Try again
            </button>
          </div>
        </section>
      )}

      {loading && (
        <p className="loading" role="status">
          <Icon name="hourglass_top" className="icon--pulse" />
          Loading held items…
        </p>
      )}

      {!loading && !loadError && !hasQuery && items?.length === 0 && (
        <section className="state" role="status">
          <h3 className="state__title">No items held right now</h3>
          <p className="state__text">
            Items logged at your counter will appear here until they are
            released or transferred.
          </p>
          <div className="state__actions">
            <Link className="btn btn--primary" to="/staff/intake">
              <Icon name="add_box" />
              Log an item
            </Link>
          </div>
        </section>
      )}

      {!loading && !loadError && !hasQuery && items?.length > 0 && (
        <HeldItemsList items={items} officeName={officeName} />
      )}

      {!loading && !loadError && hasQuery && matches.length > 0 && (
        <HeldItemsList
          items={matches}
          officeName={officeName}
          query={cleanQuery}
        />
      )}

      {lostCode && lostStatus === 'loading' && (
        <p className="loading" role="status">
          <Icon name="hourglass_top" className="icon--pulse" />
          Looking up lost report…
        </p>
      )}

      {lostFound && (
        <section className="staff-lost" aria-labelledby={lostHeadingId}>
          <h3 className="staff-lost__title" id={lostHeadingId}>
            Lost report
          </h3>
          <dl className="receipt-details">
            <div className="receipt-details__row">
              <dt>Reference code</dt>
              <dd className="counter-close__ref">{lostReport.refCode}</dd>
            </div>
            <div className="receipt-details__row">
              <dt>Description</dt>
              <dd>{lostReport.description}</dd>
            </div>
            <div className="receipt-details__row">
              <dt>Lost at</dt>
              <dd>{lostReport.areaRoute}</dd>
            </div>
            {formatReceivedDate(lostReport.dateLost) && (
              <div className="receipt-details__row">
                <dt>Date lost</dt>
                <dd>{formatReceivedDate(lostReport.dateLost)}</dd>
              </div>
            )}
            <div className="receipt-details__row">
              <dt>Status</dt>
              <dd>
                <span className="counter-close__status">
                  {lostReport.status}
                </span>
              </dd>
            </div>
          </dl>
          <div className="staff-lost__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => onOpenClosePanel?.(lostReport.refCode)}
            >
              <Icon name="check_circle" />
              Open close panel
            </button>
          </div>
        </section>
      )}

      {lostCode && lostStatus === 'not-found' && (
        <p className="counter-close__empty" role="status">
          <Icon name="info" />
          No lost report found for that reference code.
        </p>
      )}

      {lostCode && lostStatus === 'error' && (
        <section className="state state--error" role="alert">
          <h3 className="state__title">Could not look up the lost report</h3>
          <p className="state__text">
            {lostError || 'We could not look up that report right now.'}
          </p>
          {onRetryLookup && (
            <div className="state__actions">
              <button type="button" className="btn" onClick={onRetryLookup}>
                <Icon name="refresh" />
                Try again
              </button>
            </div>
          )}
        </section>
      )}

      {showNoMatch && (
        <section className="state" role="status">
          <h3 className="state__title">No matches found</h3>
          <p className="state__text">
            No held item matches “{cleanQuery}”. Try a title, category or
            BS- reference code.
          </p>
        </section>
      )}
    </>
  );
}
