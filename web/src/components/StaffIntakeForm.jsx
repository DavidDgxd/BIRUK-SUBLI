import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';
import AnnouncementDraft from './AnnouncementDraft.jsx';
import HighValueCashBadge from './HighValueCashBadge.jsx';
import LostReportFlags from './LostReportFlags.jsx';
import { captionImage, captionImageFromUrlOrNull } from '../lib/aiService.js';
import {
  captionForSubmission,
  captionOutcomeFor,
  captionSource,
  shouldApplyCaption,
  truncateAtWordBoundary,
} from '../lib/captionSuggestion.js';
import {
  submitStaffCustody,
  validateCashAmount,
  validateCashFinderDetails,
  cashRewardDate,
} from '../lib/staffIntake.js';
import { validateHandlerName } from '../lib/handlerName.js';
import {
  CATEGORY_DEFINITIONS,
  categoryDefinition,
  categoryHandling,
  isCashCategory,
  isHighValueCash,
  isOtherCategory,
} from '../lib/categories.js';
import { intakePrefillFromReport } from '../lib/foundReports.js';
import {
  TERMS_VERSION,
  termsAcknowledgementError,
} from '../lib/terms.js';
import { ACCEPTED_IMAGE_TYPES, MAX_SOURCE_BYTES } from '../lib/storage.js';

const ACCEPTED_TYPES = ACCEPTED_IMAGE_TYPES;
const MAX_PHOTO_BYTES = MAX_SOURCE_BYTES;
const MAX_TITLE_LENGTH = 120;
const MAX_SHORT_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 1000;

/*
 * 'Cash' is special: it is the one category with a statutory retention rule
 * (a 6-month reward clock, see calculate_cash_reward_date), so the form asks
 * for the amount and the finder when it is chosen. Food & Perishables shows
 * its handling rules before submit (#198). The category list, its example
 * items and each category's handling class live in lib/categories.js (#213)
 * so intake, browse and announcement drafts share them; the selected
 * category's examples and handling note are shown under the dropdown, and
 * 'Other' is gated on notes that actually identify the item.
 */

const ERROR_COPY = {
  'ai-unreachable':
    'We could not reach the matching service. Please try again in a moment.',
  'ai-failed': 'The matching service ran into a problem. Please try again.',
  'ai-bad-response':
    'The matching service sent something unexpected. Please try again.',
  'image-convert':
    'We could not process that photo. Please try a different one.',
  'image-upload': 'We could not upload the photo. Please try again.',
  'report-taken':
    'That self-report was already taken at a counter. Select another pending report.',
  db: 'We could not record this item right now. Please try again.',
};

/** Local calendar date as YYYY-MM-DD, so the max is today in the staffer's timezone. */
function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

/** Values are staff-entered, so they must be escaped before going into the print document. */
function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );
}

/*
 * Staff intake form.
 *
 * The counter officer records an item handed in at the desk. Everything is
 * required except the optional half of the cash block, because the record is
 * what makes the item findable and traceable later. On success the ref_code the
 * database generated is shown as the item receipt, with copy and print.
 */
export default function StaffIntakeForm({
  office,
  staffEmail,
  prefillReport,
  onConverted,
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [storageLocation, setStorageLocation] = useState('');
  const [description, setDescription] = useState('');
  const [dateReceived, setDateReceived] = useState(todayIso);
  const [cashAmount, setCashAmount] = useState('');
  const [finderName, setFinderName] = useState('');
  const [finderContact, setFinderContact] = useState('');
  const [receivedByName, setReceivedByName] = useState('');
  const [receivedByError, setReceivedByError] = useState('');
  const [cashErrors, setCashErrors] = useState({});
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsError, setTermsError] = useState('');
  const [photo, setPhoto] = useState(null); // { file, url, existingUrl, label }
  const [prefill, setPrefill] = useState(null);
  const [captionSuggestion, setCaptionSuggestion] = useState(null);
  const [captionAccepted, setCaptionAccepted] = useState(false);
  const [captionAttempt, setCaptionAttempt] = useState(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('idle'); // 'idle' | 'submitting' | 'done'
  const [receipt, setReceipt] = useState(null);
  const [copied, setCopied] = useState(false);
  const [copyNote, setCopyNote] = useState('');

  const titleRef = useRef(null);
  const categoryRef = useRef(null);
  const storageRef = useRef(null);
  const descriptionRef = useRef(null);
  const dateRef = useRef(null);
  const cashRef = useRef(null);
  const finderRef = useRef(null);
  const finderContactRef = useRef(null);
  const receivedByRef = useRef(null);
  const fileInputRef = useRef(null);
  const uploadButtonRef = useRef(null);
  const termsRef = useRef(null);
  const receiptRef = useRef(null);
  const prefillNoticeRef = useRef(null);
  const refCodeRef = useRef(null);
  const controllerRef = useRef(null);
  const captionControllerRef = useRef(null);
  const titleValueRef = useRef('');
  const autoFilledCaptionRef = useRef('');
  const captionDismissedRef = useRef(false);

  const titleId = useId();
  const titleHintId = useId();
  const categoryId = useId();
  const categoryHintId = useId();
  const storageId = useId();
  const storageHintId = useId();
  const descriptionId = useId();
  const descriptionHintId = useId();
  const dateId = useId();
  const cashId = useId();
  const cashHintId = useId();
  const cashErrorId = useId();
  const finderId = useId();
  const finderHintId = useId();
  const finderErrorId = useId();
  const finderContactId = useId();
  const finderContactHintId = useId();
  const finderContactErrorId = useId();
  const receivedById = useId();
  const receivedByHintId = useId();
  const receivedByErrorId = useId();
  const photoId = useId();
  const termsId = useId();
  const termsSummaryId = useId();
  const termsErrorId = useId();
  const errorId = useId();

  const isCash = isCashCategory(category);
  const handling = categoryHandling(category);
  const selectedDefinition = category ? categoryDefinition(category) : null;
  const suggestionApplied =
    captionSuggestion?.status === 'ready' &&
    title.trim() === captionSuggestion.text.trim();

  function clearCashError(field) {
    setCashErrors((current) => {
      if (!current[field]) return current;
      return { ...current, [field]: '' };
    });
  }

  // Release the preview URL when the photo is replaced, removed or unmounted.
  useEffect(() => {
    if (!photo?.file) return undefined;
    return () => URL.revokeObjectURL(photo.url);
  }, [photo]);

  // Keep the latest title available to the async caption handler, which may
  // finish after the staffer has started typing.
  useEffect(() => {
    titleValueRef.current = title;
  }, [title]);

  // US-5 / #212: offer a starting Item Name from the photo. The photo may be a
  // new file or one reused from a pending self-report (US-10); a reused photo is
  // fetched and posted to the caption endpoint. The suggestion only fills the
  // public Item Name when it is empty (or still holds the previous suggestion),
  // so a staffer's own words or a prefilled report title are never overwritten.
  // The private verification notes are never auto-filled — they stay the
  // staffer's own record of the marks and condition.
  useEffect(() => {
    captionControllerRef.current?.abort();

    const source = captionSource(photo);
    if (!source) {
      captionDismissedRef.current = false;
      setCaptionSuggestion(null);
      setCaptionAccepted(false);
      // Capture the auto-filled text before clearing the ref: the state
      // updater runs on a later render, when the ref no longer holds it.
      const autoFilled = autoFilledCaptionRef.current;
      if (autoFilled) {
        setTitle((current) =>
          current.trim() === autoFilled ? '' : current,
        );
        autoFilledCaptionRef.current = '';
      }
      return undefined;
    }

    const controller = new AbortController();
    captionControllerRef.current = controller;
    captionDismissedRef.current = false;
    setCaptionSuggestion({ status: 'loading' });
    setCaptionAccepted(false);

    const caption = source.file
      ? captionImage(source.file, controller.signal)
      : captionImageFromUrlOrNull(source.url, controller.signal);

    caption
      .then((suggestion) => {
        if (controller.signal.aborted) return;

        // `text` is capped for the Item Name input; `fullText` keeps the whole
        // caption for items.ai_caption and the announcement draft.
        const fullText = String(suggestion?.caption ?? '').trim();
        const text = truncateAtWordBoundary(fullText, MAX_TITLE_LENGTH);
        if (!text) {
          // Both newly selected and reused (pending-report) photos surface the
          // same error state so the staffer can retry or type the name.
          setCaptionSuggestion({
            status: 'error',
            message: 'We could not read this photo. Write the item name yourself.',
          });
          return;
        }

        const current = titleValueRef.current;
        if (shouldApplyCaption(current, autoFilledCaptionRef.current)) {
          autoFilledCaptionRef.current = text;
          titleValueRef.current = text;
          setTitle(text);
        }
        setCaptionSuggestion({ status: 'ready', text, fullText, textTl: suggestion?.captionTl ?? null });
      })
      .catch((captionError) => {
        if (controller.signal.aborted || captionError.name === 'AbortError')
          return;
        if (import.meta.env.DEV)
          console.warn('[StaffIntakeForm] caption', captionError);
        setCaptionAccepted(false);
        setCaptionSuggestion({
          status: 'error',
          message:
            'We could not read this photo automatically. Write the item name yourself.',
        });
      })
      .finally(() => {
        if (captionControllerRef.current === controller) {
          captionControllerRef.current = null;
        }
      });

    return () => controller.abort();
  }, [photo, captionAttempt]);

  // Abandon an in-flight submission if the page goes away.
  useEffect(() => () => controllerRef.current?.abort(), []);

  // Move focus to the receipt so screen readers announce the reference code.
  useEffect(() => {
    if (status === 'done') receiptRef.current?.focus();
  }, [status]);

  // Copy a selected self-report into the form for review (US-10). Only the
  // fields the online report actually collected are replaced. Category,
  // storage, date and cash stay as the officer entered them, so selecting a
  // report does not wipe local work.
  useEffect(() => {
    if (!prefillReport) return;

    const values = intakePrefillFromReport(prefillReport);
    captionControllerRef.current?.abort();
    captionDismissedRef.current = false;
    autoFilledCaptionRef.current = '';
    titleValueRef.current = values.title;
    setCaptionSuggestion(null);
    setCaptionAccepted(false);
    setCaptionAttempt(0);
    setTitle(values.title);
    setDescription(values.description);
    setFinderContact(values.finderContact);
    setPhoto(
      values.photoUrl
        ? {
            file: null,
            url: values.photoUrl,
            existingUrl: values.photoUrl,
            label: `Photo from ${values.refCode}`,
          }
        : null,
    );
    setPrefill({ reportId: values.reportId, refCode: values.refCode });
    setReceipt(null);
    setError('');
    setCashErrors({});
    setCopied(false);
    setCopyNote('');
    setStatus('idle');
  }, [prefillReport]);

  useEffect(() => {
    if (prefillReport) prefillNoticeRef.current?.focus({ preventScroll: true });
  }, [prefillReport]);

  function handleFileChange(event) {
    const file = event.target.files?.[0];
    event.target.value = ''; // allow re-selecting the same file later
    if (!file) return;

    if (!ACCEPTED_TYPES.includes(file.type)) {
      setError('Please choose a JPG, PNG or WebP photo.');
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      setError('That photo is larger than 8 MB. Please choose a smaller one.');
      return;
    }
    setError('');
    setPhoto({ file, url: URL.createObjectURL(file), existingUrl: null });
  }

  function applyCaptionSuggestion() {
    if (captionSuggestion?.status !== 'ready') return;
    captionDismissedRef.current = false;
    autoFilledCaptionRef.current = captionSuggestion.text;
    titleValueRef.current = captionSuggestion.text;
    setTitle(captionSuggestion.text);
    setCaptionAccepted(true);
    titleRef.current?.focus();
  }

  function dismissCaptionSuggestion() {
    captionControllerRef.current?.abort();
    captionDismissedRef.current = true;
    setCaptionAccepted(false);
    setCaptionSuggestion(null);
    const autoFilled = autoFilledCaptionRef.current;
    if (autoFilled) {
      setTitle((current) => (current.trim() === autoFilled ? '' : current));
      autoFilledCaptionRef.current = '';
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (status === 'submitting') return;
    setReceivedByError('');

    const trimmedTitle = title.trim();
    const trimmedStorage = storageLocation.trim();
    const trimmedDescription = description.trim();

    if (!trimmedTitle) {
      setError('Enter the item name.');
      titleRef.current?.focus();
      return;
    }
    if (!category) {
      setError('Choose a category.');
      categoryRef.current?.focus();
      return;
    }
    if (!trimmedStorage) {
      setError('Enter the storage location.');
      storageRef.current?.focus();
      return;
    }
    if (!trimmedDescription) {
      setError('Enter the private verification notes.');
      descriptionRef.current?.focus();
      return;
    }
    // #213: 'Other' says nothing by itself, so its notes must carry enough
    // detail to identify the item at the counter.
    if (isOtherCategory(category) && trimmedDescription.length < 10) {
      setError(
        'For “Other”, describe the item in the private verification notes so staff can identify it.',
      );
      descriptionRef.current?.focus();
      return;
    }
    if (!dateReceived) {
      setError('Choose the date the item was received.');
      dateRef.current?.focus();
      return;
    }
    if (dateReceived > todayIso()) {
      setError('The date received cannot be in the future.');
      dateRef.current?.focus();
      return;
    }
    // US-43: whoever is on shift records their own name; never pre-filled.
    const handlerError = validateHandlerName(receivedByName);
    if (handlerError) {
      setReceivedByError(handlerError);
      receivedByRef.current?.focus();
      return;
    }
    if (isCash) {
      const amountError = validateCashAmount({ category, cashAmount });
      const finderErrors = validateCashFinderDetails({
        category,
        finderName,
        finderContact,
      });
      const cashIssues = {
        ...finderErrors,
        ...(amountError ? { amount: amountError } : {}),
      };
      if (Object.keys(cashIssues).length) {
        setCashErrors(cashIssues);
        if (amountError) {
          setError(amountError);
          cashRef.current?.focus();
        } else {
          setError('Enter the finder details required for cash.');
          (cashIssues.finderName ? finderRef : finderContactRef).current?.focus();
        }
        return;
      }
    } else {
      setCashErrors({});
    }
    if (!photo) {
      setError('Add a photo of the item.');
      uploadButtonRef.current?.focus();
      return;
    }
    const acknowledgementError = termsAcknowledgementError(termsAccepted);
    if (acknowledgementError) {
      setTermsError(acknowledgementError);
      termsRef.current?.focus();
      return;
    }

    setError('');
    setCashErrors({});
    setTermsError('');
    setStatus('submitting');

    const controller = new AbortController();
    controllerRef.current = controller;
    // Auto-filled and kept unchanged also counts as accepted, so the full
    // caption reaches the draft instead of only the shortened Item Name.
    const acceptedCaption = captionForSubmission(
      captionSuggestion,
      captionAccepted || suggestionApplied,
    );
    const captionOutcome = captionOutcomeFor({
      suggestion: captionSuggestion,
      accepted: captionAccepted,
      dismissed: captionDismissedRef.current,
      title: trimmedTitle,
    });
    try {
      const result = await submitStaffCustody({
        officeId: office.id,
        title: trimmedTitle,
        description: trimmedDescription,
        category,
        storageLocation: trimmedStorage,
        dateReceived,
        cashAmount,
        finderName,
        finderContact,
        receivedByName: receivedByName.trim(),
        photo: photo.file,
        photoUrl: photo.existingUrl,
        foundReportId: prefill?.reportId ?? null,
        aiCaption: acceptedCaption,
        termsVersion: termsAccepted ? TERMS_VERSION : null,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setReceipt({
        ...result,
        title: trimmedTitle,
        category,
        storageLocation: trimmedStorage,
        dateReceived,
        rewardDate: isCash ? cashRewardDate(dateReceived) : null,
        officeName: office.name,
        counterHours: office.counterHours ?? '',
        staffEmail,
        receivedByName: receivedByName.trim(),
        aiCaption: acceptedCaption,
        aiCaptionTl: acceptedCaption ? captionSuggestion?.textTl ?? null : null,
        captionOutcome,
        isCash,
        photoFile: photo.file ?? null,
        photoUrl: result.imageUrl,
      });
      setStatus('done');
      onConverted?.(prefill);
    } catch (submitError) {
      if (controller.signal.aborted || submitError.name === 'AbortError')
        return;
      if (import.meta.env.DEV) console.error('[StaffIntakeForm]', submitError);
      setStatus('idle');
      const known = ERROR_COPY[submitError.code];
      setError(
        known ??
          (import.meta.env.DEV && submitError.message
            ? submitError.message
            : ERROR_COPY.db),
      );
    } finally {
      controllerRef.current = null;
    }
  }

  function startAnother() {
    captionControllerRef.current?.abort();
    captionDismissedRef.current = false;
    autoFilledCaptionRef.current = '';
    titleValueRef.current = '';
    setCaptionSuggestion(null);
    setCaptionAccepted(false);
    setCaptionAttempt(0);
    setTitle('');
    setCategory('');
    setStorageLocation('');
    setDescription('');
    setDateReceived(todayIso());
    setCashAmount('');
    setFinderName('');
    setFinderContact('');
    setReceivedByName('');
    setReceivedByError('');
    setCashErrors({});
    setTermsAccepted(false);
    setTermsError('');
    setPhoto(null);
    setPrefill(null);
    setReceipt(null);
    setError('');
    setCopied(false);
    setCopyNote('');
    setStatus('idle');
  }

  async function copyReference() {
    try {
      await navigator.clipboard.writeText(receipt.refCode);
      setCopied(true);
      setCopyNote('');
    } catch {
      // Clipboard access is unavailable (older browsers, non-secure origin);
      // select the code so the staffer can copy it by hand.
      const node = refCodeRef.current;
      if (node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setCopyNote('Copy failed. The code is selected; press Ctrl/Cmd+C.');
    }
  }

  function printReceipt(current) {
    const win = window.open('', 'custody-receipt', 'width=420,height=640');
    if (!win) {
      window.print();
      return;
    }

    const rows = [
      ['Item', current.title],
      ['Category', current.category],
      ['Storage location', current.storageLocation],
      ['Date received', current.dateReceived],
      ['Received by', current.receivedByName],
      ...(current.isCash && current.rewardDate
        ? [['Reward date', current.rewardDate]]
        : []),
      ['Office', current.officeName],
      ['Recorded by', current.staffEmail],
    ]
      .map(
        ([label, value]) =>
          `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`,
      )
      .join('');

    const stylesheet = new URL('/print.css', document.baseURI).href;

    win.document.write(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Item receipt ${escapeHtml(current.refCode)}</title>
<link rel="stylesheet" href="${escapeHtml(stylesheet)}">
</head>
<body>
  <h1>Item receipt</h1>
  <p class="office">${escapeHtml(current.officeName)}</p>
  <p class="ref">${escapeHtml(current.refCode)}</p>
  <table>${rows}</table>
  <p class="note">Keep this slip. Quote the reference code above when claiming the item at the counter.</p>
</body>
</html>`);
    win.document.close();
    win.focus();
    win.print();
  }

  if (status === 'done' && receipt) {
    return (
      <section className="state state--success receipt-panel" role="status">
        <h2 className="state__title" tabIndex={-1} ref={receiptRef}>
          Item received at the {receipt.officeName}
        </h2>
        <p className="state__text">
          The item was received at the {receipt.officeName} and can now be
          searched for. Give the reference code below to the finder.
        </p>
        <p className="receipt" ref={refCodeRef}>
          <span className="visually-hidden">Reference code </span>
          {receipt.refCode}
        </p>
        <dl className="receipt-details">
          <div className="receipt-details__row">
            <dt>Item</dt>
            <dd>{receipt.title}</dd>
          </div>
          <div className="receipt-details__row">
            <dt>Category</dt>
            <dd>{receipt.category}</dd>
          </div>
          <div className="receipt-details__row">
            <dt>Storage location</dt>
            <dd>{receipt.storageLocation}</dd>
          </div>
          <div className="receipt-details__row">
            <dt>Date received</dt>
            <dd>{receipt.dateReceived}</dd>
          </div>
          <div className="receipt-details__row">
            <dt>Received by</dt>
            <dd>{receipt.receivedByName}</dd>
          </div>
          {receipt.isCash && receipt.rewardDate && (
            <div className="receipt-details__row">
              <dt>Reward date</dt>
              <dd>
                {receipt.rewardDate}
                <span className="field__hint">
                  Six months after the date received.
                </span>
              </dd>
            </div>
          )}
          <div className="receipt-details__row">
            <dt>Recorded by</dt>
            <dd>{receipt.staffEmail}</dd>
          </div>
        </dl>
        <LostReportFlags itemId={receipt.itemId} />
        <AnnouncementDraft
          key={receipt.refCode}
          item={{
            title: receipt.title,
            category: receipt.category,
            aiCaption: receipt.aiCaption,
            aiCaptionTl: receipt.aiCaptionTl,
            captionOutcome: receipt.captionOutcome,
            officeName: receipt.officeName,
            counterHours: receipt.counterHours,
            isCash: receipt.isCash,
            imageUrl: receipt.imageUrl,
            photoFile: receipt.photoFile,
            photoUrl: receipt.photoUrl,
          }}
        />
        {!receipt.usedPhoto && (
          <p className="state__text">
            The photo was saved, but we could not read it for matching. This
            item can only be searched by its text details.
          </p>
        )}
        {copyNote && <p className="state__text">{copyNote}</p>}
        <div className="state__actions receipt-actions">
          <button
            type="button"
            className="btn btn--filled"
            onClick={copyReference}
          >
            <Icon name={copied ? 'check' : 'content_copy'} />
            {copied ? 'Copied' : 'Copy reference code'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => printReceipt(receipt)}
          >
            <Icon name="print" />
            Print receipt
          </button>
          <Link className="btn" to="/search">
            <Icon name="search" />
            Search held items
          </Link>
          <button type="button" className="btn" onClick={startAnother}>
            <Icon name="add" />
            Record another item
          </button>
        </div>
      </section>
    );
  }

  const submitting = status === 'submitting';

  return (
    <form
      className="form"
      aria-label="Record a found item"
      onSubmit={handleSubmit}
      noValidate
      aria-busy={submitting}
    >
      <p className="form__legend form__legend--required">
        All fields are required unless marked optional.
      </p>
      {prefill && (
        <div
          className="intake-prefill"
          ref={prefillNoticeRef}
          tabIndex={-1}
          role="status"
        >
          <Icon name="assignment_turned_in" />
          <div>
            <p className="intake-prefill__title">
              Pre-filled from self-report {prefill.refCode}
            </p>
            <p className="intake-prefill__text">
              Check the photo and private verification notes against the item
              the finder handed in. Then enter the category, storage location
              and date received.
            </p>
          </div>
        </div>
      )}

      <div className="field">
        <span className="field__label">Photo</span>
        <input
          ref={fileInputRef}
          className="visually-hidden"
          type="file"
          accept={ACCEPTED_TYPES.join(',')}
          tabIndex={-1}
          aria-hidden="true"
          onChange={handleFileChange}
        />
        <button
          type="button"
          ref={uploadButtonRef}
          className="btn"
          onClick={() => fileInputRef.current?.click()}
          aria-describedby={photoId}
        >
          <Icon name="photo_camera" />
          <span className="btn__label">
            <span>{photo ? 'Change photo' : 'Add photo'}</span>
            <small>(JPG, PNG or WebP, up to 8 MB)</small>
          </span>
        </button>
        <p className="field__hint" id={photoId}>
          Stored so people can recognise the item. Avoid photographing people or
          personal details.
        </p>
        <p className="photo-tip">
          <Icon name="lightbulb" />
          <span>
            Photograph the whole item, not ID cards, serial number stickers or
            passcode screens.
          </span>
        </p>
      </div>

      {photo && (
        <div className="photo-chip">
          <img
            className="photo-chip__img"
            src={photo.url}
            alt="Preview of the photo you selected"
            width="48"
            height="48"
            decoding="async"
          />
          <p className="photo-chip__name">
            <span className="photo-chip__file">
              {photo.file?.name ?? photo.label ?? 'Selected photo'}
            </span>
            <small>
              {photo.file
                ? 'Stored with this item'
                : 'Copied from the self-report'}
            </small>
          </p>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setPhoto(null)}
            aria-label="Remove photo"
          >
            <Icon name="close" />
          </button>
        </div>
      )}

      <div className="field">
        <label className="field__label" htmlFor={titleId}>
          Item Name
        </label>
        <input
          id={titleId}
          ref={titleRef}
          className="field__control"
          type="text"
          maxLength={MAX_TITLE_LENGTH}
          placeholder="Black leather wallet"
          required
          value={title}
          aria-describedby={error ? `${titleHintId} ${errorId}` : titleHintId}
          aria-invalid={error && !title.trim() ? 'true' : undefined}
          onChange={(event) => {
            titleValueRef.current = event.target.value;
            setTitle(event.target.value);
            if (error) setError('');
          }}
        />
        <p className="field__hint" id={titleHintId}>
          This name is public. Keep it general, and put serial numbers and
          identifying marks in the private verification notes.
        </p>
        {photo && captionSuggestion && (
          <div className="caption-suggestion" aria-live="polite">
            <p className="caption-suggestion__label">
              <Icon name="lightbulb" />
              Suggested item name from the photo
            </p>
            {captionSuggestion.status === 'loading' && (
              <p className="field__hint">Reading the photo…</p>
            )}
            {captionSuggestion.status === 'ready' && (
              <>
                <p className="caption-suggestion__text">
                  {captionSuggestion.text}
                </p>
                {captionAccepted ? (
                  <p className="field__hint">
                    Suggestion accepted. Edit the item name if needed. The
                    accepted description is saved with the item.
                  </p>
                ) : suggestionApplied ? (
                  <p className="field__hint">
                    The suggestion is in the item name. Select Use this
                    description to save it with the item, or edit the item name
                    yourself.
                  </p>
                ) : null}
                {!captionAccepted && (
                  <button
                    type="button"
                    className="btn btn--quiet"
                    onClick={applyCaptionSuggestion}
                  >
                    <Icon name="check" />
                    Use this description
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={dismissCaptionSuggestion}
                >
                  <Icon name="close" />
                  Dismiss
                </button>
              </>
            )}
            {captionSuggestion.status === 'error' && (
              <>
                <p className="field__hint">{captionSuggestion.message}</p>
                <button
                  type="button"
                  className="btn btn--quiet"
                  onClick={() => setCaptionAttempt((attempt) => attempt + 1)}
                >
                  <Icon name="refresh" />
                  Try again
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={categoryId}>
          Category
        </label>
        <select
          id={categoryId}
          ref={categoryRef}
          className="field__control field__control--select"
          value={category}
          required
          aria-describedby={
            [
              selectedDefinition ? categoryHintId : null,
              error ? errorId : null,
            ]
              .filter(Boolean)
              .join(' ') || undefined
          }
          aria-invalid={error && !category ? 'true' : undefined}
          onChange={(event) => {
            setCategory(event.target.value);
            setCashErrors({});
            if (error) setError('');
          }}
        >
          <option value="" disabled>
            Choose a category…
          </option>
          {CATEGORY_DEFINITIONS.map((definition) => (
            <option key={definition.name} value={definition.name}>
              {definition.name}
            </option>
          ))}
        </select>
        {selectedDefinition && (
          <p className="field__hint" id={categoryHintId}>
            {selectedDefinition.examples.length > 0 && (
              <>Examples: {selectedDefinition.examples.join(', ')}. </>
            )}
            {selectedDefinition.handlingNote}
          </p>
        )}
        {handling && (
          <div className="handling-notice" aria-live="polite">
            <p className="handling-notice__title">
              <Icon name="warning" />
              {handling.title}
            </p>
            <ul className="handling-notice__list">
              {handling.rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={storageId}>
          Storage location
        </label>
        <input
          id={storageId}
          ref={storageRef}
          className="field__control"
          type="text"
          maxLength={MAX_SHORT_LENGTH}
          placeholder="Locker 2, Bin B"
          required
          value={storageLocation}
          aria-describedby={
            error ? `${storageHintId} ${errorId}` : storageHintId
          }
          aria-invalid={error && !storageLocation.trim() ? 'true' : undefined}
          onChange={(event) => {
            setStorageLocation(event.target.value);
            if (error) setError('');
          }}
        />
        <p className="field__hint" id={storageHintId}>
          Staff-only. The exact shelf, locker or bin where you put the item.
        </p>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={descriptionId}>
          Private verification notes
        </label>
        <textarea
          id={descriptionId}
          ref={descriptionRef}
          className="field__control field__control--area"
          rows={4}
          maxLength={MAX_DESCRIPTION_LENGTH}
          placeholder="Well-worn bifold wallet with a slight tear on the inner lining. Serial number 67 on the inner flap. Contains a bus card."
          required
          value={description}
          aria-describedby={
            error ? `${descriptionHintId} ${errorId}` : descriptionHintId
          }
          aria-invalid={error && !description.trim() ? 'true' : undefined}
          onChange={(event) => {
            setDescription(event.target.value);
            if (error) setError('');
          }}
        />
        <p className="field__hint" id={descriptionHintId}>
          Staff-only. Serial numbers, marks, contents and condition, so staff
          can check what a claimant says against the item.
        </p>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={dateId}>
          Date received
        </label>
        <input
          id={dateId}
          ref={dateRef}
          className="field__control"
          type="date"
          max={todayIso()}
          required
          value={dateReceived}
          aria-invalid={error && !dateReceived ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setDateReceived(event.target.value);
            if (error) setError('');
          }}
        />
      </div>

      <div className="field">
        <label className="field__label" htmlFor={receivedById}>
          Received by
        </label>
        <input
          id={receivedById}
          ref={receivedByRef}
          className="field__control"
          type="text"
          value={receivedByName}
          onChange={(event) => {
            setReceivedByName(event.target.value);
            if (receivedByError) setReceivedByError('');
          }}
          autoComplete="off"
          maxLength={80}
          required
          aria-describedby={
            receivedByError
              ? `${receivedByHintId} ${receivedByErrorId}`
              : receivedByHintId
          }
          aria-invalid={receivedByError ? 'true' : undefined}
        />
        <p className="field__hint" id={receivedByHintId}>
          Your name is recorded with the item so the office knows who
          received it. Type your own name — it is not saved for the next
          entry.
        </p>
        {receivedByError && (
          <p className="field__error" id={receivedByErrorId} role="alert">
            {receivedByError}
          </p>
        )}
      </div>

      {isCash && (
        <>
          <div className="field">
            <label className="field__label" htmlFor={cashId}>
              Cash amount
            </label>
            <input
              id={cashId}
              ref={cashRef}
              className="field__control"
              type="number"
              min="0.01"
              step="0.01"
              inputMode="decimal"
              placeholder="0.00"
              value={cashAmount}
              required
              aria-describedby={
                cashErrors.amount ? `${cashHintId} ${cashErrorId}` : cashHintId
              }
              aria-invalid={cashErrors.amount ? 'true' : undefined}
              onChange={(event) => {
                setCashAmount(event.target.value);
                clearCashError('amount');
                if (error) setError('');
              }}
            />
            <p className="field__hint" id={cashHintId}>
              Count the money and enter the amount. Not shown in the public
              listing. Cash is held for six months before the finder can claim
              the reward.
            </p>
            {cashErrors.amount && (
              <p className="field__error" id={cashErrorId} role="alert">
                {cashErrors.amount}
              </p>
            )}
            {isHighValueCash(cashAmount) && (
              <div className="cash-high-value" role="status">
                <HighValueCashBadge />
                <span>
                  Store it in the locked cabinet and hand it to the staff at the
                  end of the shift.
                </span>
              </div>
            )}
          </div>

          <div className="field">
            <label className="field__label" htmlFor={finderId}>
              Finder&rsquo;s name
            </label>
            <input
              id={finderId}
              ref={finderRef}
              className="field__control"
              type="text"
              maxLength={MAX_SHORT_LENGTH}
              placeholder="Juan dela Cruz"
              required={isCash}
              value={finderName}
              aria-describedby={[
                finderHintId,
                cashErrors.finderName ? finderErrorId : null,
                error ? errorId : null,
              ]
                .filter(Boolean)
                .join(' ')}
              aria-invalid={cashErrors.finderName ? 'true' : undefined}
              onChange={(event) => {
                setFinderName(event.target.value);
                clearCashError('finderName');
                if (error) setError('');
              }}
            />
            <p className="field__hint" id={finderHintId}>
              Required for cash. The finder needs this to claim the reward.
            </p>
            {cashErrors.finderName && (
              <p className="field__error" id={finderErrorId} role="alert">
                {cashErrors.finderName}
              </p>
            )}
          </div>

          <div className="field">
            <label className="field__label" htmlFor={finderContactId}>
              Finder&rsquo;s contact
            </label>
            <input
              id={finderContactId}
              ref={finderContactRef}
              className="field__control"
              type="text"
              maxLength={MAX_SHORT_LENGTH}
              placeholder="Phone number or email"
              required={isCash}
              value={finderContact}
              aria-describedby={[
                finderContactHintId,
                cashErrors.finderContact ? finderContactErrorId : null,
                error ? errorId : null,
              ]
                .filter(Boolean)
                .join(' ')}
              aria-invalid={cashErrors.finderContact ? 'true' : undefined}
              onChange={(event) => {
                setFinderContact(event.target.value);
                clearCashError('finderContact');
                if (error) setError('');
              }}
            />
            <p className="field__hint" id={finderContactHintId}>
              Required for cash. Staff-only, and never added to the public
              announcement.
            </p>
            {cashErrors.finderContact && (
              <p className="field__error" id={finderContactErrorId} role="alert">
                {cashErrors.finderContact}
              </p>
            )}
          </div>
        </>
      )}

      <div
        className={`intake-terms${termsError ? ' intake-terms--error' : ''}`}
      >
        <p className="intake-terms__title">
          <Icon name="verified_user" />
          Before you record this item
        </p>
        <p className="intake-terms__text" id={termsSummaryId}>
          General items are held for 30 days and valuables for 90 days. After
          that, unclaimed items are donated, recycled or disposed of. Government
          IDs go back to the issuing authority and perishables are disposed of
          right away. Cash of ₱1,000 or more is flagged as high value. Unclaimed
          cash goes to the finder after six months; before then, the owner can
          claim it with a one-tenth finder reward.
        </p>
        <p className="field__hint">
          <Link to="/terms" target="_blank" rel="noopener noreferrer">
            Read the full terms and handling rules
          </Link>{' '}
          (opens in a new tab).
        </p>
        <label className="intake-terms__check" htmlFor={termsId}>
          <input
            id={termsId}
            ref={termsRef}
            type="checkbox"
            checked={termsAccepted}
            required
            aria-invalid={termsError ? 'true' : undefined}
            aria-describedby={
              termsError
                ? `${termsSummaryId} ${termsErrorId}`
                : termsSummaryId
            }
            onChange={(event) => {
              setTermsAccepted(event.target.checked);
              if (event.target.checked) setTermsError('');
            }}
          />
          <span>
            I have read and accept the terms and handling rules. This item will
            be recorded with version {TERMS_VERSION}.
          </span>
        </label>
        {termsError && (
          <p className="field__error" id={termsErrorId} role="alert">
            {termsError}
          </p>
        )}
      </div>

      <div aria-live="polite">
        {error && (
          <p className="form-error" id={errorId}>
            <Icon name="error" />
            {error}
          </p>
        )}
      </div>

      <div className="form-actions">
        <button type="submit" className="btn btn--filled" disabled={submitting}>
          <Icon name="login" />
          {submitting ? 'Recording the item…' : 'Take into custody'}
        </button>
      </div>
    </form>
  );
}
