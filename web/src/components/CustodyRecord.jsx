import { useId } from 'react';
import HighValueCashBadge from './HighValueCashBadge.jsx';
import Icon from './Icon.jsx';
import { formatPeso } from '../lib/cashReminders.js';

/*
 * Custody receipts for a closed item (US-34, #158).
 *
 * PayoutReceipt is the same record whether the office has just paid the
 * finder or reloads the page later, so the two views cannot drift. ID numbers
 * only ever arrive as their last four characters.
 */

const RECORDED_AT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Manila',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** "29 Nov 2026, 14:05" on the campus clock, or the fallback. */
function recordedAt(value, fallback) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? RECORDED_AT.format(date)
    : fallback;
}

function maskedId(idType, last4) {
  const masked = last4 ? `••••${last4}` : 'On record';
  return idType ? `${idType} ${masked}` : masked;
}

export function PayoutReceipt({ payout, isHighValueCash = false }) {
  const titleId = useId();
  return (
    <section className="payout-receipt" aria-labelledby={titleId}>
      <h2 id={titleId}>
        <Icon name="ledger_crest" />
        Finder payout recorded
      </h2>
      {isHighValueCash && (
        <div className="cash-badge-row">
          <HighValueCashBadge />
        </div>
      )}
      <p className="staff-tools__lead">
        The full amount was handed to the finder under Civil Code Art. 719.
        This record cannot be edited from the counter.
      </p>
      <dl className="payout-receipt__facts">
        <div>
          <dt>Finder</dt>
          <dd>{payout.finderName}</dd>
        </div>
        <div>
          <dt>ID presented</dt>
          <dd>{maskedId(payout.idType, payout.idLast4)}</dd>
        </div>
        <div>
          <dt>Receipt number</dt>
          <dd className="payout-receipt__ref">{payout.receiptNumber}</dd>
        </div>
        <div>
          <dt>Amount paid</dt>
          <dd>{formatPeso(payout.amount) ?? 'Amount on record'}</dd>
        </div>
        <div>
          <dt>Paid out by</dt>
          <dd>{payout.paidOutByName ?? 'Not recorded'}</dd>
        </div>
        <div>
          <dt>Recorded by</dt>
          <dd>{payout.staff ?? 'This office'}</dd>
        </div>
        <div>
          <dt>Recorded at</dt>
          <dd>{recordedAt(payout.at, 'Just now')}</dd>
        </div>
      </dl>
    </section>
  );
}

export function ReleaseRecord({ release, ownerClaim, isHighValueCash = false }) {
  const titleId = useId();
  return (
    <section className="payout-receipt" aria-labelledby={titleId}>
      <h2 id={titleId}>
        <Icon name="assignment_turned_in" />
        Released to owner
      </h2>
      {isHighValueCash && (
        <div className="cash-badge-row">
          <HighValueCashBadge />
        </div>
      )}
      <dl className="payout-receipt__facts">
        <div>
          <dt>Claimant</dt>
          <dd>{release.claimantName}</dd>
        </div>
        <div>
          <dt>ID presented</dt>
          <dd>{maskedId('', release.idLast4)}</dd>
        </div>
        <div>
          <dt>Released by</dt>
          <dd>{release.handlerName ?? 'Not recorded'}</dd>
        </div>
        <div>
          <dt>Releasing office</dt>
          <dd>{release.staff ?? 'This office'}</dd>
        </div>
        <div>
          <dt>Released at</dt>
          <dd>{recordedAt(release.at, 'On record')}</dd>
        </div>
      </dl>

      {ownerClaim && (
        <>
          <h3>Owner claim after the reward date (Art. 720)</h3>
          <p className="staff-tools__lead">
            The pending finder payout was cancelled, and the owner gave the
            finder one-tenth of the amount under Civil Code Art. 720.
          </p>
          <dl className="payout-receipt__facts">
            <div>
              <dt>Cancellation reason</dt>
              <dd>{ownerClaim.reason}</dd>
            </div>
            <div>
              <dt>1/10th finder reward</dt>
              <dd>{formatPeso(ownerClaim.rewardAmount) ?? 'Amount on record'}</dd>
            </div>
            <div>
              <dt>Reward receipt number</dt>
              <dd className="payout-receipt__ref">{ownerClaim.receiptNumber}</dd>
            </div>
            <div>
              <dt>Cancelled by</dt>
              <dd>{ownerClaim.staff ?? 'This office'}</dd>
            </div>
            <div>
              <dt>Cancelled at</dt>
              <dd>{recordedAt(ownerClaim.at, 'On record')}</dd>
            </div>
          </dl>
        </>
      )}
    </section>
  );
}
