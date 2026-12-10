import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import {
  FINDER_ID_TYPES,
  ID_LAST4_PATTERN,
  releaseCashRewardToFinder,
} from '../lib/cashReward.js';
import { formatPeso } from '../lib/cashReminders.js';
import { validateHandlerName } from '../lib/handlerName.js';

const PAYOUT_ERROR_COPY = {
  forbidden:
    'Only the office currently holding this item can pay the finder. Sign in with that office and try again.',
  duplicate:
    'This reward has already been paid out. The first payout receipt is the record.',
  db: 'We could not record the finder payout. Please try again.',
};

/*
 * US-34: pay a held cash item to its finder after the six-month reward date
 * (Civil Code Art. 719). The office hands over the full amount — no share or
 * deduction — and the receipt keeps only the last four ID digits.
 *
 * The form owns its state so the item page is not carrying four more fields.
 * onPaidOut receives the recorded receipt so the page can hide the release
 * forms and show the payout record.
 */
export default function FinderPayoutForm({
  itemId,
  amount,
  defaultFinderName = '',
  onPaidOut,
}) {
  const [finderName, setFinderName] = useState(defaultFinderName);
  const [idType, setIdType] = useState('');
  const [idLast4, setIdLast4] = useState('');
  const [receiptNumber, setReceiptNumber] = useState('');
  const [paidOutByName, setPaidOutByName] = useState('');
  const [paidOutByError, setPaidOutByError] = useState('');
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');

  const finderNameRef = useRef(null);
  const idTypeRef = useRef(null);
  const idLast4Ref = useRef(null);
  const receiptRef = useRef(null);
  const paidOutByRef = useRef(null);

  const finderNameId = useId();
  const idTypeId = useId();
  const idLast4Id = useId();
  const receiptId = useId();
  const paidOutById = useId();
  const paidOutByErrorId = useId();

  // The finder name from US-27 intake arrives after the cash check. Fill it in
  // once, and never overwrite what the officer has typed since.
  useEffect(() => {
    if (defaultFinderName) {
      setFinderName((current) => current || defaultFinderName);
    }
  }, [defaultFinderName]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (status === 'saving') return;
    setPaidOutByError('');

    const cleanName = finderName.trim();
    const cleanType = idType.trim();
    const cleanLast4 = idLast4.trim();
    const cleanReceipt = receiptNumber.trim();

    if (!cleanName) {
      setError("Enter the finder's name.");
      finderNameRef.current?.focus();
      return;
    }
    if (!cleanType) {
      setError('Enter the ID type the finder presented.');
      idTypeRef.current?.focus();
      return;
    }
    if (!cleanLast4) {
      setError("Enter the last 4 digits of the finder's ID number.");
      idLast4Ref.current?.focus();
      return;
    }
    if (!ID_LAST4_PATTERN.test(cleanLast4)) {
      setError('Enter only the last 4 digits of the ID number.');
      idLast4Ref.current?.focus();
      return;
    }
    if (!cleanReceipt) {
      setError('Enter the payout receipt number.');
      receiptRef.current?.focus();
      return;
    }
    const cleanPaidOutBy = paidOutByName.trim();
    const handlerError = validateHandlerName(cleanPaidOutBy);
    if (handlerError) {
      setPaidOutByError(
        handlerError === 'Enter your name.'
          ? 'Enter your name as the staff paying out this reward.'
          : handlerError,
      );
      paidOutByRef.current?.focus();
      return;
    }

    setError('');
    setStatus('saving');

    try {
      const recorded = await releaseCashRewardToFinder({
        itemId,
        finderName: cleanName,
        idType: cleanType,
        idLast4: cleanLast4,
        receiptNumber: cleanReceipt,
        paidOutByName: cleanPaidOutBy,
      });
      setStatus('idle');
      onPaidOut?.(recorded);
    } catch (payoutFailure) {
      if (import.meta.env.DEV) {
        console.error('[FinderPayoutForm]', payoutFailure);
      }
      setStatus('idle');
      setError(
        payoutFailure.code === 'validation' || payoutFailure.code === 'not-due'
          ? payoutFailure.message
          : (PAYOUT_ERROR_COPY[payoutFailure.code] ?? PAYOUT_ERROR_COPY.db),
      );
    }
  }

  return (
    <form
      className="staff-form finder-payout"
      aria-label="Release cash reward to finder"
      onSubmit={handleSubmit}
      noValidate
    >
      <p className="finder-payout__status">Reward date passed</p>
      <h3>Release Cash Reward to Finder (Art. 719)</h3>
      <p className="staff-tools__lead">
        Six months have passed since this cash was received. Hand the finder the
        full amount held and record the receipt. No share or deduction is taken.
      </p>

      <p className="finder-payout__amount">
        <span>Amount to pay in full</span>
        <strong>{formatPeso(amount) ?? 'Amount on record'}</strong>
      </p>

      <div className="field">
        <label className="field__label" htmlFor={finderNameId}>
          Finder name
        </label>
        <input
          id={finderNameId}
          ref={finderNameRef}
          className="field__control"
          type="text"
          value={finderName}
          onChange={(event) => {
            setFinderName(event.target.value);
            setError('');
          }}
          autoComplete="off"
          maxLength={200}
          required
          disabled={status === 'saving'}
          aria-invalid={Boolean(error) && !finderName.trim()}
        />
      </div>

      <div className="field">
        <label className="field__label" htmlFor={idTypeId}>
          ID type
        </label>
        <input
          id={idTypeId}
          ref={idTypeRef}
          className="field__control"
          type="text"
          list={`${idTypeId}-options`}
          value={idType}
          onChange={(event) => {
            setIdType(event.target.value);
            setError('');
          }}
          placeholder="e.g. National ID (PhilSys)"
          autoComplete="off"
          maxLength={80}
          required
          disabled={status === 'saving'}
          aria-invalid={Boolean(error) && !idType.trim()}
        />
        <datalist id={`${idTypeId}-options`}>
          {FINDER_ID_TYPES.map((type) => (
            <option key={type} value={type} />
          ))}
        </datalist>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={idLast4Id}>
          Last 4 digits of ID
        </label>
        <input
          id={idLast4Id}
          ref={idLast4Ref}
          className="field__control finder-payout__id"
          type="text"
          value={idLast4}
          onChange={(event) => {
            setIdLast4(event.target.value);
            setError('');
          }}
          inputMode="numeric"
          autoComplete="off"
          maxLength={4}
          pattern="[0-9]{4}"
          required
          disabled={status === 'saving'}
          aria-invalid={Boolean(error) && !ID_LAST4_PATTERN.test(idLast4)}
        />
        <p className="field__hint">
          Only the last 4 digits are stored, never the full ID number. This
          keeps the finder&rsquo;s identity private.
        </p>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={receiptId}>
          Receipt number
        </label>
        <input
          id={receiptId}
          ref={receiptRef}
          className="field__control"
          type="text"
          value={receiptNumber}
          onChange={(event) => {
            setReceiptNumber(event.target.value);
            setError('');
          }}
          autoComplete="off"
          maxLength={80}
          required
          disabled={status === 'saving'}
          aria-invalid={Boolean(error) && !receiptNumber.trim()}
        />
      </div>

      <div className="field">
        <label className="field__label" htmlFor={paidOutById}>
          Paid out by
        </label>
        <input
          id={paidOutById}
          ref={paidOutByRef}
          className="field__control"
          type="text"
          value={paidOutByName}
          onChange={(event) => {
            setPaidOutByName(event.target.value);
            if (paidOutByError) setPaidOutByError('');
            setError('');
          }}
          autoComplete="off"
          maxLength={80}
          required
          disabled={status === 'saving'}
          aria-describedby={paidOutByError ? paidOutByErrorId : undefined}
          aria-invalid={paidOutByError ? 'true' : undefined}
        />
        <p className="field__hint">
          Your name is recorded with the payout so the office knows who
          handed the reward over.
        </p>
        {paidOutByError && (
          <p className="field__error" id={paidOutByErrorId} role="alert">
            {paidOutByError}
          </p>
        )}
      </div>

      <div aria-live="polite">
        {error && (
          <p className="form-error">
            <Icon name="error" />
            {error}
          </p>
        )}
      </div>

      <button
        type="submit"
        className="btn btn--primary"
        disabled={status === 'saving'}
      >
        <Icon name={status === 'saving' ? 'hourglass_top' : 'verified_user'} />
        {status === 'saving' ? 'Recording payout…' : 'Pay finder in full'}
      </button>
    </form>
  );
}
