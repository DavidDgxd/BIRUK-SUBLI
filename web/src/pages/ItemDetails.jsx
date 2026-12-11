import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import SiteHeader from '../components/SiteHeader.jsx';
import SiteFooter from '../components/SiteFooter.jsx';
import FinderPayoutForm from '../components/FinderPayoutForm.jsx';
import HighValueCashBadge from '../components/HighValueCashBadge.jsx';
import { PayoutReceipt, ReleaseRecord } from '../components/CustodyRecord.jsx';
import Icon from '../components/Icon.jsx';
import PrivateNotes from '../components/PrivateNotes.jsx';
import { useStaffAuth } from '../context/StaffAuthContext.jsx';
import { fetchCustodyRecord } from '../lib/itemCustody.js';
import { fetchPublicItem } from '../lib/itemDetails.js';
import { setItemCashAmount } from '../lib/itemCashAmount.js';
import { releaseItemAtCounter } from '../lib/itemRelease.js';
import { validateHandlerName } from '../lib/handlerName.js';
import { fetchPrivateNotes } from '../lib/staffItems.js';
import {
  art720Reward,
  isRewardDateDue,
  itemStatusLabel,
} from '../lib/cashReward.js';
import {
  fetchCashHolding,
  formatPeso,
  withOwnerClaimRewardNote,
} from '../lib/cashReminders.js';
import { transferItemCustody } from '../lib/itemTransfer.js';
import { listOfficeOptions } from '../lib/offices.js';
import { calibrateMatchScore } from '../lib/searchItems.js';

const ERROR_COPY = {
  'not-found':
    'We could not find that item. It may already have been released, or the link may be mistyped.',
  db: 'We could not load this item right now. Please try again.',
};

const TRANSFER_ERROR_COPY = {
  forbidden:
    'Only the office currently holding this item can transfer it. Sign in with that office and try again.',
  db: 'We could not update the holding office. Please try again.',
};

const RELEASE_ERROR_COPY = {
  validation:
    'Enter both the claimant name and the ID reference they presented.',
  forbidden:
    'Only the office currently holding this item can release it. Sign in with that office and try again.',
  duplicate:
    'This item has already been released. Its original claimant and release time were kept.',
  db: 'We could not release the item. Please try again.',
};

/** Intake date as "8 Oct 2026", or null when the value is missing or unparseable. */
function formatLoggedDate(value) {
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
 * Standalone item detail page (US-18), mounted at /items/:id.
 *
 * US-18 asks for a result's photo, description and holding office. This page
 * shows the photo, the classification and the office to walk into, and says
 * what the desk will ask — but deliberately not items.description. That column
 * is the staff verification record (marks, serial numbers, condition) and was
 * hidden from the public in 8bb92fd so it could not be read here and recited at
 * the counter to pass the check. The photo is the claimant's evidence; the desk
 * check stays the proof.
 *
 * It loads the item by id rather than reading the result the searcher clicked,
 * so the page also works when opened directly, refreshed, or shared as a link.
 * The match percentage is the one thing that genuinely belongs to the search
 * that led here, so it is passed through router state and simply omitted when
 * there was no search.
 */
export default function ItemDetails() {
  const { id } = useParams();
  const { state } = useLocation();
  const navigate = useNavigate();

  const { office: staffOffice, status: staffStatus } = useStaffAuth();

  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState(null); // { key, item } or { key, error }
  const [imageFailed, setImageFailed] = useState(false);
  const [officeOptions, setOfficeOptions] = useState(null);
  const [officeError, setOfficeError] = useState('');
  const [selectedOfficeId, setSelectedOfficeId] = useState('');
  const [transferStatus, setTransferStatus] = useState('idle');
  const [transferError, setTransferError] = useState('');
  const [transferredTo, setTransferredTo] = useState('');
  const [claimantName, setClaimantName] = useState('');
  const [claimantIdRef, setClaimantIdRef] = useState('');
  const [releasedByName, setReleasedByName] = useState('');
  const [releasedByError, setReleasedByError] = useState('');
  const [releaseNotes, setReleaseNotes] = useState('');
  const [releaseStatus, setReleaseStatus] = useState('idle');
  const [releaseError, setReleaseError] = useState('');
  const [releasedTo, setReleasedTo] = useState('');
  const [releaseRecord, setReleaseRecord] = useState(null); // { itemId, record } or { itemId, failed }
  const [cancelReason, setCancelReason] = useState('');
  const [oneTenthReceipt, setOneTenthReceipt] = useState('');
  const [paidOut, setPaidOut] = useState(null);
  const [cashHolding, setCashHolding] = useState(null); // { itemId, isCash, cashAmount, isHighValueCash, rewardDate, finderName, failed }
  const [cashEntryAmount, setCashEntryAmount] = useState('');
  const [cashEntryStatus, setCashEntryStatus] = useState('idle');
  const [cashEntryError, setCashEntryError] = useState('');
  const [cashEntrySaved, setCashEntrySaved] = useState(null);
  const [highValueAcknowledged, setHighValueAcknowledged] = useState(false);
  const [custody, setCustody] = useState(null); // { key, record } or { key, error }
  const [privateNotes, setPrivateNotes] = useState(null); // { itemId, notes } or { itemId, failed }
  const headingRef = useRef(null);
  const transferNoteRef = useRef(null);
  const transferFocusPendingRef = useRef(false);
  const releaseNoteRef = useRef(null);
  const paidOutNoteRef = useRef(null);
  const transferSelectId = useId();
  const releaseNameRef = useRef(null);
  const releaseIdRef = useRef(null);
  const releasedByRef = useRef(null);
  const cancelReasonRef = useRef(null);
  const oneTenthReceiptRef = useRef(null);
  const highValueAckRef = useRef(null);
  const cashEntryRef = useRef(null);
  const releaseNameId = useId();
  const releaseIdFieldId = useId();
  const releasedById = useId();
  const releasedByErrorId = useId();
  const releaseNotesId = useId();
  const cancelReasonId = useId();
  const oneTenthReceiptId = useId();
  const highValueAckId = useId();
  const cashEntryId = useId();
  const cashEntryHintId = useId();
  const cashEntryErrorId = useId();

  // Identifies the fetch in flight, so a slow response for a previously viewed
  // item cannot overwrite the one now on screen.
  const key = `${id}|${attempt}`;

  useEffect(() => {
    const controller = new AbortController();

    fetchPublicItem(id, controller.signal)
      .then((item) => {
        if (!controller.signal.aborted) setOutcome({ key, item });
      })
      .catch((error) => {
        if (controller.signal.aborted || error.name === 'AbortError') return;
        setOutcome({ key, error });
      });

    return () => controller.abort();
  }, [id, key]);

  // A photo that failed for one item must not leave the next one broken.
  useEffect(() => {
    setImageFailed(false);
  }, [id]);

  // Transfer and release feedback belongs to one item, not the next one opened.
  useEffect(() => {
    setSelectedOfficeId('');
    setTransferError('');
    setTransferredTo('');
    setTransferStatus('idle');
    setClaimantName('');
    setClaimantIdRef('');
    setReleasedByName('');
    setReleasedByError('');
    setReleaseNotes('');
    setReleaseError('');
    setReleaseStatus('idle');
    setReleasedTo('');
    setReleaseRecord(null);
    setCancelReason('');
    setOneTenthReceipt('');
    setPaidOut(null);
    setCashHolding(null);
    setCashEntryAmount('');
    setCashEntryStatus('idle');
    setCashEntryError('');
    setCashEntrySaved(null);
    setHighValueAcknowledged(false);
  }, [id]);

  const loading = outcome?.key !== key;
  const error = loading ? null : outcome.error;
  const item = loading ? null : (outcome.item ?? null);
  const holdingOfficeId = item?.holding_office_id ?? null;

  // #158: a paid-out or released item is a 404 in the public view. The office
  // holding it can still read its custody record; the server decides who may.
  const publicMissing = error?.code === 'not-found';
  const staffOfficeId = staffOffice?.id ?? null;

  useEffect(() => {
    if (!publicMissing || !staffOfficeId) return undefined;

    const controller = new AbortController();
    fetchCustodyRecord(id, controller.signal)
      .then((record) => {
        if (!controller.signal.aborted) setCustody({ key, record });
      })
      .catch((custodyError) => {
        if (controller.signal.aborted || custodyError.name === 'AbortError') {
          return;
        }
        // Another office (or a lapsed session) is refused on the server and
        // sees the same 404 as the public. Only a real failure is an error.
        if (custodyError.code === 'forbidden') {
          setCustody({ key, record: null });
          return;
        }
        if (import.meta.env.DEV) console.error('[ItemDetails] custody', custodyError);
        setCustody({ key, error: custodyError });
      });

    return () => controller.abort();
  }, [publicMissing, staffOfficeId, id, key]);

  const custodyLoaded = custody?.key === key;
  const custodyPending =
    publicMissing &&
    (staffStatus === 'loading' || (Boolean(staffOfficeId) && !custodyLoaded));
  const custodyRecord =
    publicMissing && staffOfficeId && custodyLoaded ? custody.record : null;
  const custodyError =
    publicMissing && staffOfficeId && custodyLoaded ? custody.error : null;
  const showNotFound =
    publicMissing && !custodyPending && !custodyRecord && !custodyError;

  // Move focus to the item heading once it replaces the loading state, so
  // screen readers start there. The page always opens loading, so focusing on
  // mount would find no heading. It runs once per item: the public view, or
  // the custody record after a 404. A reload of the same item (after a
  // transfer) briefly clears the item, so the last focused id is remembered
  // to keep that reload from pulling focus back to the heading.
  const headingItemId = item?.id ?? custodyRecord?.id ?? null;
  const focusedItemIdRef = useRef(null);
  useEffect(() => {
    if (headingItemId && headingItemId !== focusedItemIdRef.current) {
      focusedItemIdRef.current = headingItemId;
      headingRef.current?.focus();
    }
  }, [headingItemId]);

  // A transfer reloads the page, which unmounts the form whose button had
  // focus. Once the reload finishes, focus the confirmation instead, so a
  // screen reader reads it rather than losing its place.
  useEffect(() => {
    if (!transferFocusPendingRef.current || loading || !transferredTo) return;
    if (transferNoteRef.current) {
      transferFocusPendingRef.current = false;
      transferNoteRef.current.focus();
    }
  }, [loading, transferredTo]);

  // A release or a cash payout ends custody, so the staff form whose button
  // had focus disappears in the same render that shows the confirmation. Move
  // focus to that confirmation, as the transfer does. Neither reloads the
  // page, and both are cleared when another item opens, so each fires once.
  useEffect(() => {
    if (releasedTo) releaseNoteRef.current?.focus();
  }, [releasedTo]);

  useEffect(() => {
    if (paidOut) paidOutNoteRef.current?.focus();
  }, [paidOut]);

  const staffHoldsItem = Boolean(
    item &&
    staffOffice &&
    item.status === 'held' &&
    item.holding_office_id === staffOffice.id,
  );

  const canTransfer = Boolean(staffHoldsItem && !releasedTo && !paidOut);

  const canRelease = Boolean(staffHoldsItem && !releasedTo && !paidOut);

  // #205: the office holding the item reads its private verification notes,
  // on the live item and on a closed item's custody record alike. The items
  // RLS policy is what limits the read; this only avoids asking needlessly.
  const notesItemId =
    (item && staffOffice && item.holding_office_id === staffOffice.id
      ? item.id
      : null) ??
    custodyRecord?.id ??
    null;

  useEffect(() => {
    if (!notesItemId) return undefined;

    const controller = new AbortController();
    fetchPrivateNotes(notesItemId, controller.signal)
      .then((notes) => {
        if (!controller.signal.aborted) {
          setPrivateNotes({ itemId: notesItemId, notes });
        }
      })
      .catch((notesError) => {
        if (controller.signal.aborted || notesError.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[ItemDetails] notes', notesError);
        setPrivateNotes({ itemId: notesItemId, failed: true });
      });

    return () => controller.abort();
  }, [notesItemId]);

  const notesState =
    notesItemId && privateNotes?.itemId === notesItemId ? privateNotes : null;

  // Cash released to its owner owes the finder one-tenth (Civil Code Art. 720,
  // US-28). The public projection leaves the amount out, so the holding office
  // reads it from the items table. US-46 also uses this read to flag high-value
  // cash and to offer the amount entry for a legacy null amount.
  useEffect(() => {
    if (!staffHoldsItem) return undefined;

    const controller = new AbortController();
    fetchCashHolding(id, controller.signal)
      .then((holding) => {
        if (!controller.signal.aborted) {
          setCashHolding({ itemId: id, ...holding });
        }
      })
      .catch((error) => {
        if (controller.signal.aborted || error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[ItemDetails] cash', error);
        setCashHolding({ itemId: id, isCash: false, failed: true });
      });

    return () => controller.abort();
  }, [staffHoldsItem, id]);

  const releasingCash = cashHolding?.itemId === id && cashHolding.isCash;
  const cashHighValue =
    releasingCash && cashHolding.isHighValueCash === true;
  // Legacy cash rows may predate the required amount (US-46). The officer can
  // record it from this page; the RPC recomputes the high-value flag.
  const cashAmountMissing =
    releasingCash &&
    !cashHolding.failed &&
    (cashHolding.cashAmount == null || cashHolding.cashAmount <= 0);
  const cashCheckFailed = cashHolding?.itemId === id && cashHolding.failed;
  // The cash check for this item has loaded or failed; handleRelease runs it
  // itself when a confirm arrives first.
  const cashChecked = cashHolding?.itemId === id;
  const ownerFinderReward = releasingCash
    ? formatPeso(art720Reward(cashHolding.cashAmount))
    : null;

  // US-34: past the six-month reward date the finder may collect the full
  // amount, and an owner claim instead owes the finder one-tenth (Art. 720).
  const rewardDue =
    releasingCash && isRewardDateDue(cashHolding.rewardDate) && !paidOut;

  useEffect(() => {
    if (!canTransfer) return undefined;

    const controller = new AbortController();
    let active = true;

    setOfficeError('');
    setOfficeOptions(null);

    listOfficeOptions({ signal: controller.signal })
      .then((rows) => {
        if (!active) return;
        // Suspended offices are already excluded in the query.
        setOfficeOptions(rows.filter((row) => row.id !== holdingOfficeId));
      })
      .catch((loadError) => {
        if (!active || loadError.name === 'AbortError') return;
        if (import.meta.env.DEV) console.error('[ItemDetails]', loadError);
        setOfficeOptions([]);
        setOfficeError('We could not load the office list. Please try again.');
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [canTransfer, holdingOfficeId]);

  async function handleTransfer(event) {
    event.preventDefault();
    if (!selectedOfficeId || transferStatus === 'saving') return;

    setTransferError('');
    setTransferStatus('saving');

    try {
      await transferItemCustody({
        itemId: item.id,
        newOfficeId: selectedOfficeId,
      });
      const target = officeOptions?.find(
        (option) => option.id === selectedOfficeId,
      );
      setTransferredTo(target?.name ?? 'The selected office');
      setSelectedOfficeId('');
      setTransferStatus('idle');
      transferFocusPendingRef.current = true;
      setAttempt((n) => n + 1);
    } catch (transferFailure) {
      if (import.meta.env.DEV) console.error('[ItemDetails]', transferFailure);
      setTransferStatus('idle');
      setTransferError(
        TRANSFER_ERROR_COPY[transferFailure.code] ?? TRANSFER_ERROR_COPY.db,
      );
    }
  }

  // #229: the release RPC returns nothing, so read the stored record back
  // straight away. The page then shows the same claimant, masked ID, office
  // and server time as a reload would, not a copy of the form input.
  // A retry keeps its button on screen (marked busy) so keyboard focus stays
  // put, then hands focus to the release confirmation once the record shows.
  async function loadReleaseRecord(itemId, { retry = false } = {}) {
    setReleaseRecord(
      retry ? { itemId, failed: true, loading: true } : { itemId },
    );
    try {
      const record = await fetchCustodyRecord(itemId);
      if (!record?.release) {
        setReleaseRecord({ itemId, failed: true });
        return;
      }
      if (retry) releaseNoteRef.current?.focus();
      setReleaseRecord({ itemId, record });
    } catch (recordError) {
      if (import.meta.env.DEV) console.error('[ItemDetails] release record', recordError);
      setReleaseRecord({ itemId, failed: true });
    }
  }

  async function handleRelease(event) {
    event.preventDefault();
    if (releaseStatus === 'saving') return;
    setReleasedByError('');

    const cleanName = claimantName.trim();
    const cleanIdRef = claimantIdRef.trim();

    if (!cleanName) {
      setReleaseError("Enter the claimant's name.");
      releaseNameRef.current?.focus();
      return;
    }
    if (!cleanIdRef) {
      setReleaseError('Enter the ID reference presented by the claimant.');
      releaseIdRef.current?.focus();
      return;
    }
    const cleanReleasedBy = releasedByName.trim();
    const handlerError = validateHandlerName(cleanReleasedBy, {
      emptyMessage: 'Enter your name as the staff releasing this item.',
    });
    if (handlerError) {
      setReleasedByError(handlerError);
      releasedByRef.current?.focus();
      return;
    }

    setReleaseError('');
    setReleasedByError('');
    setReleaseStatus('saving');

    // A confirm that beats the cash check waits for it here instead of being
    // blocked up front, so non-cash releases never sit behind a disabled
    // button and a cash release still cannot skip the Art. 720 line.
    let holding = cashChecked ? cashHolding : null;
    if (!holding) {
      try {
        holding = { itemId: id, ...(await fetchCashHolding(id)) };
        setCashHolding(holding);
      } catch (cashFailure) {
        if (import.meta.env.DEV) console.error('[ItemDetails] cash', cashFailure);
        setCashHolding({ itemId: id, isCash: false, failed: true });
        setReleaseStatus('idle');
        setReleaseError(
          'We could not check whether this item is cash. Review the note above, then confirm again.',
        );
        return;
      }
    }

    // US-46: high-value cash only leaves the counter after the officer confirms
    // the claimant correctly stated the amount and the bills or coins.
    if (holding.isHighValueCash === true && !highValueAcknowledged) {
      setReleaseStatus('idle');
      setReleaseError(
        'Confirm the claimant correctly stated the amount and the bills or coins.',
      );
      highValueAckRef.current?.focus();
      return;
    }

    // Past the six-month reward date the owner claim must record why the
    // pending finder payout is cancelled and the one-tenth reward receipt.
    const art720 =
      holding.isCash === true && isRewardDateDue(holding.rewardDate);

    if (art720 && !cancelReason.trim()) {
      setReleaseStatus('idle');
      setReleaseError(
        'Enter the reason the pending finder payout is cancelled.',
      );
      cancelReasonRef.current?.focus();
      return;
    }
    if (art720 && !oneTenthReceipt.trim()) {
      setReleaseStatus('idle');
      setReleaseError(
        'Enter the receipt number for the 1/10th finder reward.',
      );
      oneTenthReceiptRef.current?.focus();
      return;
    }

    try {
      const released = await releaseItemAtCounter({
        itemId: item.id,
        officeId: staffOffice.id,
        claimantName: cleanName,
        claimantIdRef: cleanIdRef,
        releasedByName: cleanReleasedBy,
        releaseNotes: holding.isCash
          ? withOwnerClaimRewardNote(releaseNotes, holding.cashAmount)
          : releaseNotes,
        cancelReason: art720 ? cancelReason : null,
        oneTenthRewardReceiptNumber: art720 ? oneTenthReceipt : null,
        cashRewardDue: art720,
        highValueCash: holding.isHighValueCash === true,
        highValueAcknowledged,
      });
      setReleasedTo(released.claimantName);
      setClaimantName('');
      setClaimantIdRef('');
      setReleasedByName('');
      setReleasedByError('');
      setReleaseNotes('');
      setCancelReason('');
      setOneTenthReceipt('');
      setHighValueAcknowledged(false);
      setReleaseStatus('idle');
      loadReleaseRecord(id);
    } catch (releaseFailure) {
      if (import.meta.env.DEV) console.error('[ItemDetails]', releaseFailure);
      setReleaseStatus('idle');
      setReleaseError(
        releaseFailure.code === 'validation'
          ? releaseFailure.message
          : (RELEASE_ERROR_COPY[releaseFailure.code] ?? RELEASE_ERROR_COPY.db),
      );
    }
  }

  async function handleCashAmount(event) {
    event.preventDefault();
    if (cashEntryStatus === 'saving') return;
    setCashEntryError('');

    const text = cashEntryAmount.trim();
    const value = Number(text);
    if (!text || !Number.isFinite(value) || value <= 0) {
      setCashEntryError('Enter the amount counted.');
      cashEntryRef.current?.focus();
      return;
    }

    setCashEntryStatus('saving');
    try {
      const saved = await setItemCashAmount({
        itemId: id,
        cashAmount: value,
      });
      setCashHolding((current) =>
        current?.itemId === id
          ? {
              ...current,
              cashAmount: saved.cashAmount,
              isHighValueCash: saved.isHighValueCash,
            }
          : current,
      );
      setCashEntrySaved(saved.cashAmount);
      setCashEntryAmount('');
      setCashEntryStatus('idle');
    } catch (entryFailure) {
      if (entryFailure.name === 'AbortError') return;
      if (import.meta.env.DEV) {
        console.error('[ItemDetails] cash amount', entryFailure);
      }
      setCashEntryStatus('idle');
      setCashEntryError(
        entryFailure.code === 'validation'
          ? entryFailure.message
          : 'We could not save the cash amount. Please try again.',
      );
    }
  }

  function handlePaidOut(recorded) {
    setPaidOut({
      ...recorded,
      amount: cashHolding?.cashAmount ?? null,
      isHighValueCash: cashHolding?.isHighValueCash === true,
      staff: staffOffice?.name ?? null,
      at: new Date().toISOString(),
    });
  }

  const showImage = Boolean(item?.image_url) && !imageFailed;
  const logged = formatLoggedDate(item?.created_at);

  const similarity = Number.isFinite(state?.similarity)
    ? state.similarity
    : null;
  const match = similarity === null ? null : calibrateMatchScore(similarity);

  /*
   * React Router records its position in the session history as `idx`, so a
   * value above 0 means a results page is behind this one in this tab — and
   * going back restores it exactly as it was, photo query and all, which a link
   * to /search could not (the uploaded photo lives only in history state).
   * A page opened in a fresh tab starts at 0 and has nothing to go back to.
   */
  const canGoBack =
    typeof window !== 'undefined' && (window.history.state?.idx ?? 0) > 0;

  const releaseRecordState =
    releaseRecord?.itemId === id ? releaseRecord : null;

  const heldStatus = paidOut
    ? itemStatusLabel('paid_to_finder')
    : releasedTo
      ? itemStatusLabel('released')
      : item?.status === 'held'
        ? itemStatusLabel('held')
        : item?.status;

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <div className="shell">
        <SiteHeader />
        <main id="main" className="item-page">
          {canGoBack ? (
            <button
              type="button"
              className="back-link back-link--button"
              onClick={() => navigate(-1)}
            >
              <Icon name="arrow_back" />
              Back to results
            </button>
          ) : (
            <Link className="back-link" to="/">
              <Icon name="arrow_back" />
              Back to search
            </Link>
          )}

          {(loading || custodyPending) && (
            <>
              <h1 className="visually-hidden">Item details</h1>
              <p className="loading" role="status">
                <Icon name="search" className="icon--pulse" />
                Loading item details…
              </p>
            </>
          )}

          {showNotFound && (
            <section className="state" role="status">
              <h1>Item not found</h1>
              <p className="state__text">{ERROR_COPY['not-found']}</p>
              {import.meta.env.DEV && (
                <p className="state__debug">{error.message}</p>
              )}
              <div className="state__actions">
                <Link className="btn btn--primary" to="/">
                  <Icon name="search" />
                  Search for your item
                </Link>
              </div>
            </section>
          )}

          {((error && error.code !== 'not-found') || custodyError) && (
            <section className="state state--error" role="alert">
              <h1>Something went wrong</h1>
              <p className="state__text">
                {ERROR_COPY[(custodyError ?? error).code] ?? ERROR_COPY.db}
              </p>
              {import.meta.env.DEV && (
                <p className="state__debug">{(custodyError ?? error).message}</p>
              )}
              <div className="state__actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  <Icon name="refresh" />
                  Try again
                </button>
                <Link className="btn btn--quiet" to="/">
                  <Icon name="search" />
                  Search for your item
                </Link>
              </div>
            </section>
          )}

          {custodyRecord && (
            <>
              <div className="item-summary">
                <p className="item-status">
                  <span className="dot" aria-hidden="true" />
                  {itemStatusLabel(custodyRecord.status)}
                </p>
                <h1 tabIndex={-1} ref={headingRef}>
                  {custodyRecord.title}
                </h1>
                <p className="item-meta">
                  {custodyRecord.category}. Reference {custodyRecord.refCode}.
                  Held at {custodyRecord.holdingOfficeName}. Received by{' '}
                  {custodyRecord.receivedByName ?? 'Not recorded'}.
                </p>
                {custodyRecord.isHighValueCash && (
                  <div className="cash-badge-row">
                    <HighValueCashBadge />
                  </div>
                )}
                <p className="status-note">
                  <Icon name="lock" />
                  <span>
                    Staff record for the holding office. This item has left
                    custody, so the public link shows “Item not found”.
                  </span>
                </p>
              </div>

              {notesState && <PrivateNotes state={notesState} />}

              {custodyRecord.payout && (
                <PayoutReceipt
                  payout={custodyRecord.payout}
                  isHighValueCash={custodyRecord.isHighValueCash}
                />
              )}
              {custodyRecord.release && (
                <ReleaseRecord
                  release={custodyRecord.release}
                  ownerClaim={custodyRecord.ownerClaim}
                  isHighValueCash={custodyRecord.isHighValueCash}
                />
              )}
            </>
          )}

          {item && (
            <>
              <div className="item-hero">
                <figure className="item-photo">
                  {showImage ? (
                    <img
                      src={item.image_url}
                      alt={`Photo of ${item.title}`}
                      width="800"
                      height="600"
                      decoding="async"
                      onError={() => setImageFailed(true)}
                    />
                  ) : (
                    <div
                      className="item-photo__empty"
                      role="img"
                      aria-label="No photo available"
                    >
                      <Icon name="hide_image" />
                    </div>
                  )}
                </figure>

                <div className="item-summary">
                  <p className="item-status">
                    <span className="dot" aria-hidden="true" />
                    {heldStatus}
                  </p>
                  <h1 tabIndex={-1} ref={headingRef}>
                    {item.title}
                  </h1>
                  <p className="item-meta">
                    {item.category}. Reference {item.ref_code}.
                    {logged && ` Logged ${logged}.`}
                    {item.received_by_name &&
                      ` Received by ${item.received_by_name}.`}
                    {match?.percent != null &&
                      ` ${match.percent}% search match.`}
                  </p>

                  {cashHighValue && (
                    <div className="cash-badge-row">
                      <HighValueCashBadge />
                    </div>
                  )}

                  {releasedTo && (
                    <p
                      className="status-note"
                      role="status"
                      tabIndex={-1}
                      ref={releaseNoteRef}
                    >
                      <Icon name="check_circle" />
                      <span>
                        Released to {releasedTo}. The item is no longer visible
                        in public search.
                      </span>
                    </p>
                  )}

                  {transferredTo && !releasedTo && (
                    <p
                      className="status-note"
                      role="status"
                      tabIndex={-1}
                      ref={transferNoteRef}
                    >
                      <Icon name="check_circle" />
                      <span>
                        Custody updated. {transferredTo} now holds this item.
                      </span>
                    </p>
                  )}

                  {paidOut && (
                    <p
                      className="status-note"
                      role="status"
                      tabIndex={-1}
                      ref={paidOutNoteRef}
                    >
                      <Icon name="check_circle" />
                      <span>
                        Cash reward paid to the finder. The item is no longer
                        visible in public search or the cash reminders.
                      </span>
                    </p>
                  )}
                </div>
              </div>

              <div className="item-facts">
                <section aria-labelledby="held-at-title">
                  <h2 id="held-at-title">Held at</h2>
                  <div className="fact">
                    <p className="fact__name">{item.holding_office_name}</p>
                    <p>{item.office_address}</p>
                    <p>{item.counter_hours}</p>
                  </div>
                </section>

                <section aria-labelledby="before-title">
                  <h2 id="before-title">Before you go</h2>
                  <ul className="checklist">
                    <li>
                      <Icon name="check" />
                      <span>Bring a valid ID for the counter check.</span>
                    </li>
                    <li>
                      <Icon name="check" />
                      <span>
                        Be ready to describe unique marks, serial numbers or
                        condition.
                      </span>
                    </li>
                    <li>
                      <Icon name="check" />
                      <span>
                        Collect in person. There are no online claims or
                        delivery.
                      </span>
                    </li>
                  </ul>
                </section>
              </div>

              {notesState && <PrivateNotes state={notesState} />}

              {paidOut && (
                <PayoutReceipt
                  payout={paidOut}
                  isHighValueCash={paidOut.isHighValueCash === true}
                />
              )}

              {releasedTo && releaseRecordState?.record && (
                <ReleaseRecord
                  release={releaseRecordState.record.release}
                  ownerClaim={releaseRecordState.record.ownerClaim}
                  isHighValueCash={
                    releaseRecordState.record.isHighValueCash === true ||
                    cashHighValue
                  }
                />
              )}

              {releasedTo && (
                <div aria-live="polite">
                  {releaseRecordState?.failed && (
                    <>
                      <p className="form-error">
                        <Icon name="error" />
                        The release was saved, but its record could not load.
                      </p>
                      <button
                        type="button"
                        className="btn btn--quiet"
                        aria-disabled={releaseRecordState.loading || undefined}
                        onClick={() => {
                          if (!releaseRecordState.loading) {
                            loadReleaseRecord(id, { retry: true });
                          }
                        }}
                      >
                        <Icon
                          name={
                            releaseRecordState.loading
                              ? 'hourglass_top'
                              : 'refresh'
                          }
                        />
                        {releaseRecordState.loading
                          ? 'Loading release record…'
                          : 'Show release record'}
                      </button>
                    </>
                  )}
                </div>
              )}

              {cashAmountMissing && (
                <section
                  className="staff-tools"
                  aria-labelledby="cash-amount-title"
                >
                  <h2 id="cash-amount-title">Cash amount not recorded</h2>
                  <p className="staff-tools__lead">
                    This cash was logged before an amount was required. Count
                    the money and enter it so the reward and the high-value
                    flag are correct.
                  </p>
                  <form
                    className="staff-form"
                    aria-label="Record cash amount"
                    onSubmit={handleCashAmount}
                    noValidate
                  >
                    <div className="field">
                      <label className="field__label" htmlFor={cashEntryId}>
                        Amount counted
                      </label>
                      <input
                        id={cashEntryId}
                        ref={cashEntryRef}
                        className="field__control"
                        type="number"
                        min="0.01"
                        step="0.01"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={cashEntryAmount}
                        required
                        disabled={cashEntryStatus === 'saving'}
                        aria-describedby={
                          cashEntryError
                            ? `${cashEntryHintId} ${cashEntryErrorId}`
                            : cashEntryHintId
                        }
                        aria-invalid={cashEntryError ? 'true' : undefined}
                        onChange={(event) => {
                          setCashEntryAmount(event.target.value);
                          if (cashEntryError) setCashEntryError('');
                        }}
                      />
                      <p className="field__hint" id={cashEntryHintId}>
                        Staff-only and never shown in public search. ₱1,000.00
                        or more is high value.
                      </p>
                      {cashEntryError && (
                        <p
                          className="field__error"
                          id={cashEntryErrorId}
                          role="alert"
                        >
                          {cashEntryError}
                        </p>
                      )}
                    </div>
                    <button
                      type="submit"
                      className="btn btn--primary"
                      disabled={cashEntryStatus === 'saving'}
                    >
                      <Icon
                        name={
                          cashEntryStatus === 'saving'
                            ? 'hourglass_top'
                            : 'payments'
                        }
                      />
                      {cashEntryStatus === 'saving'
                        ? 'Saving…'
                        : 'Save cash amount'}
                    </button>
                  </form>
                </section>
              )}

              {cashEntrySaved != null && !cashAmountMissing && (
                <p className="status-note" role="status">
                  <Icon name="check_circle" />
                  <span>
                    Cash amount saved. The high-value flag has been updated.
                  </span>
                </p>
              )}

              {(canRelease || canTransfer) && (
                <section className="staff-tools" aria-labelledby="staff-title">
                  <h2 id="staff-title">Staff controls</h2>
                  <p className="staff-tools__lead">
                    These controls update the custody record. They are only
                    shown to the office holding this item.
                  </p>

                  {rewardDue && (
                    <FinderPayoutForm
                      itemId={item.id}
                      amount={cashHolding.cashAmount}
                      defaultFinderName={cashHolding.finderName}
                      onPaidOut={handlePaidOut}
                    />
                  )}

                  {canRelease && (
                    <form
                      className="staff-form"
                      aria-label="Release item to claimant"
                      onSubmit={handleRelease}
                      noValidate
                    >
                      <h3>Release item to claimant</h3>
                      <p className="staff-tools__lead">
                        Confirm that the person at the counter presented a valid
                        ID. Recording the release removes the item from public
                        search and keeps the counter record traceable.
                      </p>

                      {releasingCash && !rewardDue && (
                        <p className="cash-release-note">
                          <Icon name="info" />
                          <span>
                            This is cash. When the owner claims it, the owner
                            gives the finder a reward of one-tenth of the amount
                            (Civil Code Art. 720)
                            {ownerFinderReward
                              ? `: ${ownerFinderReward} of ${formatPeso(cashHolding.cashAmount)}.`
                              : '.'}{' '}
                            This is added to the release notes when you confirm.
                          </span>
                        </p>
                      )}

                      {rewardDue && (
                        <div className="art-720-notice" role="note">
                          <p className="art-720-notice__title">
                            <Icon name="warning" />
                            Civil Code Art. 720 notice
                          </p>
                          <p>
                            The owner can still claim this cash. The owner gives
                            the finder one-tenth
                            {ownerFinderReward
                              ? ` (${ownerFinderReward} of ${formatPeso(cashHolding.cashAmount)})`
                              : ' of the amount held'}
                            , and the pending finder payout is cancelled.
                            Record the reason and the reward receipt below
                            before releasing.
                          </p>
                        </div>
                      )}

                      {cashCheckFailed && (
                        <p className="cash-release-note" role="status">
                          <Icon name="warning" />
                          <span>
                            We could not check whether this item is cash. If it
                            is, the owner gives the finder a reward of one-tenth
                            of the amount (Civil Code Art. 720). Add that to the
                            release notes.
                          </span>
                        </p>
                      )}

                      <div className="field">
                        <label className="field__label" htmlFor={releaseNameId}>
                          Claimant name
                        </label>
                        <input
                          id={releaseNameId}
                          ref={releaseNameRef}
                          className="field__control"
                          type="text"
                          value={claimantName}
                          onChange={(event) => {
                            setClaimantName(event.target.value);
                            setReleaseError('');
                          }}
                          autoComplete="off"
                          maxLength={200}
                          required
                          disabled={releaseStatus === 'saving'}
                          aria-invalid={
                            Boolean(releaseError) && !claimantName.trim()
                          }
                        />
                      </div>

                      <div className="field">
                        <label
                          className="field__label"
                          htmlFor={releaseIdFieldId}
                        >
                          ID reference
                        </label>
                        <input
                          id={releaseIdFieldId}
                          ref={releaseIdRef}
                          className="field__control"
                          type="text"
                          value={claimantIdRef}
                          onChange={(event) => {
                            setClaimantIdRef(event.target.value);
                            setReleaseError('');
                          }}
                          placeholder="e.g. UBID-4921"
                          autoComplete="off"
                          maxLength={100}
                          required
                          disabled={releaseStatus === 'saving'}
                          aria-invalid={
                            Boolean(releaseError) && !claimantIdRef.trim()
                          }
                        />
                        <p className="field__hint">
                          ID type and the last four characters only. Do not
                          record the full ID number.
                        </p>
                      </div>

                      <div className="field">
                        <label className="field__label" htmlFor={releasedById}>
                          Released by
                        </label>
                        <input
                          id={releasedById}
                          ref={releasedByRef}
                          className="field__control"
                          type="text"
                          value={releasedByName}
                          onChange={(event) => {
                            setReleasedByName(event.target.value);
                            if (releasedByError) setReleasedByError('');
                            setReleaseError('');
                          }}
                          autoComplete="off"
                          maxLength={80}
                          required
                          disabled={releaseStatus === 'saving'}
                          aria-describedby={
                            releasedByError ? releasedByErrorId : undefined
                          }
                          aria-invalid={releasedByError ? 'true' : undefined}
                        />
                        <p className="field__hint">
                          Your name is recorded with the release so the
                          office knows who handed the item over.
                        </p>
                        {releasedByError && (
                          <p
                            className="field__error"
                            id={releasedByErrorId}
                            role="alert"
                          >
                            {releasedByError}
                          </p>
                        )}
                      </div>

                      {rewardDue && (
                        <>
                          <div className="field">
                            <label
                              className="field__label"
                              htmlFor={cancelReasonId}
                            >
                              Pending payout cancellation reason
                            </label>
                            <textarea
                              id={cancelReasonId}
                              ref={cancelReasonRef}
                              className="field__control field__control--area"
                              value={cancelReason}
                              onChange={(event) => {
                                setCancelReason(event.target.value);
                                setReleaseError('');
                              }}
                              maxLength={500}
                              required
                              disabled={releaseStatus === 'saving'}
                            />
                            <p className="field__hint">
                              Why the finder payout is being cancelled, for the
                              counter record.
                            </p>
                          </div>

                          <div className="field">
                            <label
                              className="field__label"
                              htmlFor={oneTenthReceiptId}
                            >
                              1/10th Finder Reward Receipt Number
                            </label>
                            <input
                              id={oneTenthReceiptId}
                              ref={oneTenthReceiptRef}
                              className="field__control"
                              type="text"
                              value={oneTenthReceipt}
                              onChange={(event) => {
                                setOneTenthReceipt(event.target.value);
                                setReleaseError('');
                              }}
                              autoComplete="off"
                              maxLength={80}
                              required
                              disabled={releaseStatus === 'saving'}
                            />
                            <p className="field__hint">
                              Receipt for the one-tenth reward the owner gave
                              the finder.
                            </p>
                          </div>
                        </>
                      )}

                      <div className="field">
                        <label
                          className="field__label"
                          htmlFor={releaseNotesId}
                        >
                          Release notes
                          <span className="field__optional">Optional</span>
                        </label>
                        <textarea
                          id={releaseNotesId}
                          className="field__control field__control--area"
                          value={releaseNotes}
                          onChange={(event) =>
                            setReleaseNotes(event.target.value)
                          }
                          maxLength={1000}
                          disabled={releaseStatus === 'saving'}
                        />
                      </div>

                      {cashHighValue && (
                        <div className="field">
                          <label
                            className="check-toggle"
                            htmlFor={highValueAckId}
                          >
                            <input
                              id={highValueAckId}
                              ref={highValueAckRef}
                              type="checkbox"
                              checked={highValueAcknowledged}
                              onChange={(event) => {
                                setHighValueAcknowledged(event.target.checked);
                                setReleaseError('');
                              }}
                              disabled={releaseStatus === 'saving'}
                            />
                            Claimant correctly stated the amount and the bills
                            or coins
                          </label>
                          <p className="field__hint">
                            High-value cash. Count the bills or coins with the
                            claimant before you hand it over.
                          </p>
                        </div>
                      )}

                      <div aria-live="polite">
                        {releaseError && (
                          <p className="form-error">
                            <Icon name="error" />
                            {releaseError}
                          </p>
                        )}
                      </div>

                      <button
                        type="submit"
                        className="btn btn--primary"
                        disabled={releaseStatus === 'saving'}
                      >
                        <Icon
                          name={
                            releaseStatus === 'saving'
                              ? 'hourglass_top'
                              : 'assignment_turned_in'
                          }
                        />
                        {releaseStatus === 'saving'
                          ? 'Releasing…'
                          : 'Confirm release'}
                      </button>
                    </form>
                  )}

                  {canTransfer && (
                    <details className="staff-disclose">
                      <summary>Move item to another office</summary>
                      <form
                        className="staff-form"
                        aria-label="Update holding office"
                        onSubmit={handleTransfer}
                      >
                        <h3>Update holding office</h3>
                        <p className="staff-tools__lead">
                          Use this after physically moving the item to another
                          counter. It stays searchable and keeps its reference
                          code.
                        </p>

                        <div className="field">
                          <label
                            className="field__label"
                            htmlFor={transferSelectId}
                          >
                            New holding office
                          </label>
                          <select
                            id={transferSelectId}
                            className="field__control field__control--select"
                            value={selectedOfficeId}
                            onChange={(event) => {
                              setSelectedOfficeId(event.target.value);
                              setTransferError('');
                            }}
                            disabled={transferStatus === 'saving' || !officeOptions}
                            required
                          >
                            <option value="">
                              {officeOptions
                                ? 'Choose an office'
                                : 'Loading offices…'}
                            </option>
                            {officeOptions?.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div aria-live="polite">
                          {officeError && (
                            <p className="form-error">
                              <Icon name="error" />
                              {officeError}
                            </p>
                          )}
                          {transferError && (
                            <p className="form-error">
                              <Icon name="error" />
                              {transferError}
                            </p>
                          )}
                        </div>

                        <button
                          type="submit"
                          className="btn btn--primary"
                          disabled={
                            !selectedOfficeId ||
                            transferStatus === 'saving' ||
                            !officeOptions
                          }
                        >
                          <Icon
                            name={
                              transferStatus === 'saving'
                                ? 'hourglass_top'
                                : 'swap_horiz'
                            }
                          />
                          {transferStatus === 'saving'
                            ? 'Updating…'
                            : 'Update holding office'}
                        </button>
                      </form>
                    </details>
                  )}
                </section>
              )}
            </>
          )}
        </main>
        <SiteFooter />
      </div>
    </>
  );
}
