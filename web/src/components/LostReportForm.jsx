import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';
import FieldLabel from './FieldLabel.jsx';
import PhotoDropzone from './PhotoDropzone.jsx';
import {
  MAX_DAYS_AGO,
  lostDateError,
  lostDateWindow,
  submitLostReport,
} from '../lib/lostReport.js';
import {
  CONTACT_FORMAT_MESSAGE,
  isValidContact,
} from '../lib/contactFormat.js';

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_SHORT_LENGTH = 120;

const ERROR_COPY = {
  'ai-unreachable':
    'We could not reach the matching service. Please try again in a moment.',
  'ai-failed': 'The matching service ran into a problem. Please try again.',
  'ai-bad-response':
    'The matching service sent something unexpected. Please try again.',
  db: 'We could not save your report right now. Please try again.',
};

/*
 * Public lost-item report form. No account needed.
 *
 * On success it shows the reference code the database generated. Reports are
 * matched against held items behind the scenes; the citizen brings the code to
 * the Security Office counter, which is why it is the one thing we must give
 * back. Closure is staff-only (issue #193): the confirmation shows no close
 * link and no close key.
 */
export default function LostReportForm({ onReceiptChange }) {
  const [description, setDescription] = useState('');
  const [areaRoute, setAreaRoute] = useState('');
  const [dateLost, setDateLost] = useState(() => lostDateWindow().max);
  const [timeLost, setTimeLost] = useState('');
  const [contactInfo, setContactInfo] = useState('');
  const [contactError, setContactError] = useState('');
  const [photo, setPhoto] = useState(null); // { file, url }
  const [error, setError] = useState('');
  // The server refused the date (its campus clock can disagree with ours).
  const [dateRejected, setDateRejected] = useState(false);
  const [status, setStatus] = useState('idle'); // 'idle' | 'submitting' | 'done'
  const [receipt, setReceipt] = useState(null); // { refCode, usedPhoto }

  const descriptionRef = useRef(null);
  const areaRouteRef = useRef(null);
  const dateLostRef = useRef(null);
  const contactRef = useRef(null);
  const fileInputRef = useRef(null);
  const receiptRef = useRef(null);
  const controllerRef = useRef(null);

  const descriptionId = useId();
  const descriptionHintId = useId();
  const areaId = useId();
  const areaHintId = useId();
  const dateWindow = lostDateWindow();
  const dateId = useId();
  const dateHintId = useId();
  const timeId = useId();
  const timeHintId = useId();
  const contactId = useId();
  const contactHintId = useId();
  const contactErrorId = useId();
  const photoId = useId();
  const photoHintId = useId();
  const errorId = useId();
  const receiptTitleId = useId();

  // Release the preview URL when the photo is replaced, removed or unmounted.
  useEffect(() => {
    if (!photo) return undefined;
    return () => URL.revokeObjectURL(photo.url);
  }, [photo]);

  // Abandon an in-flight submission if the page goes away.
  useEffect(() => () => controllerRef.current?.abort(), []);

  // Move focus to the receipt so screen readers announce the reference code.
  useEffect(() => {
    if (status === 'done') receiptRef.current?.focus();
  }, [status]);

  // Let the page swap its heading and lead for the receipt state.
  useEffect(() => {
    onReceiptChange?.(status === 'done');
  }, [status, onReceiptChange]);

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
    setPhoto({ file, url: URL.createObjectURL(file) });
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (status === 'submitting') return;
    setContactError('');

    const trimmedDescription = description.trim();
    const trimmedArea = areaRoute.trim();

    if (!trimmedDescription) {
      setError('Describe the item you lost.');
      descriptionRef.current?.focus();
      return;
    }
    if (!trimmedArea) {
      setError('Tell us where you think you lost it.');
      areaRouteRef.current?.focus();
      return;
    }
    const dateError = lostDateError(dateLost);
    if (dateError) {
      setError(dateError);
      dateLostRef.current?.focus();
      return;
    }
    // Contact is optional here, so it is only checked when filled in (#231).
    if (contactInfo.trim() && !isValidContact(contactInfo)) {
      setContactError(CONTACT_FORMAT_MESSAGE);
      contactRef.current?.focus();
      return;
    }

    setError('');
    setContactError('');
    setDateRejected(false);
    setStatus('submitting');

    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await submitLostReport({
        description: trimmedDescription,
        areaRoute: trimmedArea,
        dateLost,
        timeLost,
        contactInfo,
        photo: photo?.file ?? null,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setReceipt(result);
      setStatus('done');
    } catch (submitError) {
      if (controller.signal.aborted || submitError.name === 'AbortError')
        return;
      if (import.meta.env.DEV) console.error('[LostReportForm]', submitError);
      setStatus('idle');
      if (submitError.code === 'date') {
        setDateRejected(true);
        setError(submitError.message);
        dateLostRef.current?.focus();
        return;
      }
      setError(ERROR_COPY[submitError.code] ?? ERROR_COPY.db);
    } finally {
      controllerRef.current = null;
    }
  }

  if (status === 'done' && receipt) {
    return (
      <section
        className="state state--success receipt-panel"
        role="status"
        aria-labelledby={receiptTitleId}
      >
        <h2 className="receipt-panel__title" id={receiptTitleId}>
          Save your reference code
        </h2>
        <dl className="receipt-details">
          <div className="receipt-details__row">
            <dt>Reference code</dt>
            <dd>
              <p className="receipt" tabIndex={-1} ref={receiptRef}>
                {receipt.refCode}
              </p>
            </dd>
          </div>
        </dl>

        <p className="state__text">
          Keep this reference code. Bring it with you or quote it at the
          Security Office counter. Staff will ask for it to hand over a matching
          item or, once you have found yours, to close your report.
        </p>
        {photo && !receipt.usedPhoto && (
          <p className="state__text">
            We could not read your photo, so your report was matched on the
            description alone.
          </p>
        )}
        <p className="state__text">
          We will match new items against your description automatically. There
          is no need to file again.
        </p>
        <div className="state__actions receipt-actions">
          <Link className="btn btn--primary" to="/">
            <Icon name="home" />
            Home
          </Link>
        </div>
      </section>
    );
  }

  const submitting = status === 'submitting';

  return (
    <form
      className="form"
      aria-label="Report a lost item"
      onSubmit={handleSubmit}
      noValidate
      aria-busy={submitting}
    >
      <p className="form__legend form__legend--required">
        Fields marked * are required.
      </p>

      <div className="field">
        <FieldLabel htmlFor={descriptionId} required>
          What did you lose?
        </FieldLabel>
        <textarea
          id={descriptionId}
          ref={descriptionRef}
          className="field__control field__control--area"
          rows={4}
          maxLength={MAX_DESCRIPTION_LENGTH}
          placeholder="Blue backpack with a white logo, laptop inside"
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
          Colour, brand, marks and contents all help matching. English or
          Filipino is fine.
        </p>
      </div>

      <div className="field">
        <FieldLabel htmlFor={areaId} required>
          Where do you think you lost it?
        </FieldLabel>
        <input
          id={areaId}
          ref={areaRouteRef}
          className="field__control"
          type="text"
          maxLength={MAX_SHORT_LENGTH}
          placeholder="UB Cardinals Gym, or the covered walk from the main gate"
          required
          value={areaRoute}
          aria-describedby={error ? `${areaHintId} ${errorId}` : areaHintId}
          aria-invalid={error && !areaRoute.trim() ? 'true' : undefined}
          onChange={(event) => {
            setAreaRoute(event.target.value);
            if (error) setError('');
          }}
        />
        <p className="field__hint" id={areaHintId}>
          A street, landmark or the route you were travelling.
        </p>
      </div>

      <div className="field-row">
        <div className="field">
          <FieldLabel htmlFor={dateId} required>
            Date lost
          </FieldLabel>
          <input
            id={dateId}
            ref={dateLostRef}
            className="field__control"
            type="date"
            min={dateWindow.min}
            max={dateWindow.max}
            required
            value={dateLost}
            aria-invalid={
              error && (dateRejected || error === lostDateError(dateLost))
                ? 'true'
                : undefined
            }
            aria-describedby={
              [dateHintId, error ? errorId : null].filter(Boolean).join(' ')
            }
            onChange={(event) => {
              setDateLost(event.target.value);
              setDateRejected(false);
              if (error) setError('');
            }}
          />
          <p className="field__hint" id={dateHintId}>
            Within the last {MAX_DAYS_AGO} days.
          </p>
        </div>

        <div className="field">
          <FieldLabel htmlFor={timeId}>Time lost</FieldLabel>
          <input
            id={timeId}
            className="field__control"
            type="time"
            value={timeLost}
            aria-describedby={timeHintId}
            onChange={(event) => setTimeLost(event.target.value)}
          />
          <p className="field__hint" id={timeHintId}>
            Roughly when? Leave it blank if you are not sure.
          </p>
        </div>
      </div>

      <div className="field">
        <FieldLabel htmlFor={contactId}>Contact information</FieldLabel>
        <input
          id={contactId}
          ref={contactRef}
          className="field__control"
          type="text"
          maxLength={MAX_SHORT_LENGTH}
          placeholder="Phone number or email"
          autoComplete="tel"
          value={contactInfo}
          aria-describedby={
            contactError ? `${contactHintId} ${contactErrorId}` : contactHintId
          }
          aria-invalid={contactError ? 'true' : undefined}
          onChange={(event) => {
            setContactInfo(event.target.value);
            if (contactError) setContactError('');
          }}
        />
        {contactError && (
          <p className="field__error" id={contactErrorId} role="alert">
            <Icon name="error" />
            {contactError}
          </p>
        )}
        <p className="field__hint" id={contactHintId}>
          Only counter staff can see this. It is used to reach you if your item
          turns up. If you leave this empty, we can&rsquo;t contact you. Check
          the search yourself, or ask at the counter with your LR- reference
          code.
        </p>
      </div>

      <div className="field">
        <FieldLabel htmlFor={photoId}>Photo</FieldLabel>
        <PhotoDropzone
          id={photoId}
          inputRef={fileInputRef}
          accept={ACCEPTED_TYPES.join(',')}
          describedBy={error ? `${photoHintId} ${errorId}` : photoHintId}
          photo={photo}
          photoNote="Used once to improve matching"
          onChange={handleFileChange}
          onRemove={() => setPhoto(null)}
        />
        <p className="field__hint" id={photoHintId}>
          JPG, PNG or WebP, up to 8 MB. A photo is matched against your
          description. It is not stored with your report.
        </p>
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
        <button type="submit" className="btn btn--primary" disabled={submitting}>
          <Icon name="send" />
          {submitting ? 'Filing your report…' : 'Submit report'}
        </button>
      </div>
    </form>
  );
}
