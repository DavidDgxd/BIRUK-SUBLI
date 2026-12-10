import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import {
  captionImageOrNull,
  captionImageFromUrlOrNull,
} from '../lib/aiService.js';
import { captionSource } from '../lib/captionSuggestion.js';
import {
  buildAnnouncementDrafts,
  copyAnnouncement,
  hidesAnnouncementPhoto,
  sanitizeAnnouncementText,
  updateAnnouncementDraft,
} from '../lib/announcementDraft.js';

const CAPTION_WARNING =
  'We could not read the photo. The draft uses the item name only. Add any public details you want to include.';
const CAPTION_PENDING_NOTICE =
  'The photo description was still being read, so the draft uses the item name only.';

/* Facebook only accepts PNG from a paste, so the preview photo is re-encoded
 * once up front instead of at click time. */
async function toPngBlob(blob) {
  if (!blob || blob.type === 'image/png') return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  }
}

const buildFor = (item, caption) => {
  const generated = buildAnnouncementDrafts({ ...item, aiCaption: item.aiCaption || caption?.caption || '', aiCaptionTl: caption?.captionTl ?? item.aiCaptionTl ?? '' });
  return generated.en || generated.tl
    ? { phase: 'ready', en: generated.en, tl: generated.tl }
    : { phase: 'empty', en: '', tl: '' };
};

/* Editable public announcement on the item receipt (US-24). Private notes,
 * cash amounts and finder/claimant fields are never passed to the generator.
 * Cash and Documents / IDs photos are never previewed, copied or captioned,
 * matching public browse and search (#106). */
const CAPTION_OUTCOMES = new Set([
  'accepted',
  'edited',
  'dismissed',
  'unavailable',
  'pending',
]);

export default function AnnouncementDraft({ item }) {
  const {
    title, category, aiCaption, aiCaptionTl, officeName, counterHours, isCash,
    captionOutcome,
  } = item ?? {};
  const hidePhoto = hidesAnnouncementPhoto({ category, isCash });
  const imageUrl = hidePhoto ? null : item?.imageUrl;
  const photoFile = hidePhoto ? null : item?.photoFile;
  const photoUrl = hidePhoto ? null : item?.photoUrl;
  const safeTitle = sanitizeAnnouncementText(title, { maxLength: 120 });
  // Intake reports what happened to its caption (#230). With an outcome the
  // draft is built from staff input and any accepted caption right away —
  // it must never caption the photo again, or a dismissed caption returns.
  const hasCaptionOutcome = CAPTION_OUTCOMES.has(captionOutcome);
  const englishId = useId();
  const filipinoId = useId();
  const hintId = useId();
  const headingId = useId();
  const englishRef = useRef(null);
  const filipinoRef = useRef(null);
  const [draft, setDraft] = useState(() =>
    hasCaptionOutcome || (aiCaption && aiCaptionTl) || !(photoFile || photoUrl)
      ? buildFor(item ?? {})
      : { phase: 'loading', en: '', tl: '' },
  );
  const [notice, setNotice] = useState(() => {
    if (hidePhoto || !(photoFile || photoUrl)) return '';
    if (captionOutcome === 'unavailable') return CAPTION_WARNING;
    if (captionOutcome === 'pending') return CAPTION_PENDING_NOTICE;
    return '';
  });
  const [copyState, setCopyState] = useState('idle');
  const [photoBlob, setPhotoBlob] = useState(null);
  const copying = copyState.endsWith('-copying');

  // Fetch the photo ahead of the click so clipboard.write() runs while the
  // click's transient activation is still valid (Safari/iOS requirement).
  useEffect(() => {
    if (!imageUrl) {
      setPhotoBlob(null);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    fetch(imageUrl, { signal: controller.signal })
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => (blob ? toPngBlob(blob) : null))
      .then((blob) => { if (active) setPhotoBlob(blob); })
      .catch(() => { if (active) setPhotoBlob(null); });
    return () => {
      active = false;
      controller.abort();
    };
  }, [imageUrl]);

  useEffect(() => {
    if (hasCaptionOutcome) return undefined;
    const source = captionSource({ file: photoFile, url: photoUrl });
    if ((aiCaption && aiCaptionTl) || !source) return undefined;

    const controller = new AbortController();
    const base = { title, category, aiCaption, officeName, counterHours, isCash };
    setDraft({ phase: 'loading', en: '', tl: '' });
    setNotice('');

    const caption = source.file
      ? captionImageOrNull(source.file, controller.signal)
      : captionImageFromUrlOrNull(source.url, controller.signal);

    caption
      .then((suggestion) => {
        if (controller.signal.aborted) return;
        setDraft(buildFor(base, suggestion));
        if (!suggestion) setNotice(CAPTION_WARNING);
      })
      .catch((error) => {
        if (controller.signal.aborted || error.name === 'AbortError') return;
        if (import.meta.env.DEV) console.warn('[AnnouncementDraft]', error);
        setDraft(buildFor(base));
        setNotice(CAPTION_WARNING);
      });

    return () => controller.abort();
  }, [aiCaption, aiCaptionTl, hasCaptionOutcome, category, counterHours, isCash, officeName, photoFile, photoUrl, title]);

  function editVersion(language, value) {
    setDraft((current) => updateAnnouncementDraft(current, language, value));
    setCopyState('idle');
    setNotice('');
  }
  // The button state and the click guard must agree on what each action copies.
  const textForAction = (action) => (
    action === 'both' ? draft.en || draft.tl : draft[action] ?? ''
  );
  async function handleCopy(action) {
    if (copying) return;
    if (action === 'photo') {
      if (!photoBlob) return;
    } else if (!textForAction(action).trim()) {
      return;
    }
    setCopyState(`${action}-copying`);
    try {
      await copyAnnouncement(action, {
        en: draft.en, tl: draft.tl, photoBlob,
      });
      setCopyState(`${action}-copied`);
      if (action === 'photo') {
        setNotice('Photo copied. Paste it into Facebook.');
      } else if (action === 'both') {
        setNotice('Both versions are on your clipboard.');
      } else {
        setNotice('Copied to your clipboard.');
      }
    } catch {
      if (action === 'photo') {
        setCopyState('error');
        setNotice('Copy failed — save the photo from the preview instead.');
        return;
      }
      const target = action === 'tl' ? filipinoRef : englishRef;
      target.current?.focus();
      target.current?.select();
      setCopyState('error');
      setNotice('Copy failed — the text is selected, press Ctrl/Cmd+C.');
    }
  }

  return (
    <section
      className="caption-suggestion announcement-draft"
      aria-labelledby={headingId}
    >
      <div className="announcement-draft__head">
        <div>
          <h3 className="caption-suggestion__label" id={headingId}>
            <Icon name="campaign" />
            Announcement draft
          </h3>
          <p className="field__hint">
            Auto-drafted for your office&rsquo;s public page. Private notes,
            serial numbers, contact details and cash amounts are left out.
          </p>
        </div>
        {imageUrl && (
          <img
            className="announcement-draft__photo"
            src={imageUrl}
            alt={`Photo of ${safeTitle || 'found item'}`}
            width="96"
            height="96"
            loading="lazy"
            decoding="async"
          />
        )}
      </div>

      {draft.phase === 'loading' && (
        <p className="loading" role="status">
          <Icon name="hourglass_top" className="icon--pulse" />
          Drafting the announcement…
        </p>
      )}

      {draft.phase === 'empty' && (
        <p className="field__hint" role="status">
          We could not draft an announcement for this item. Add a public title
          above and try again.
        </p>
      )}

      {draft.phase === 'ready' && (
        <>
          <div className="announcement-draft__versions">
            {[
              ['en', 'English announcement', englishRef, englishId],
              ['tl', 'Filipino announcement', filipinoRef, filipinoId],
            ].map(([language, label, ref, id]) => (
              <div key={language}>
                <label className="field__label" htmlFor={id}>{label}</label>
                <textarea id={id} ref={ref} rows={10} lang={language}
                  className="field__control field__control--area announcement-draft__text"
                  value={draft[language]} aria-describedby={hintId}
                  onChange={(event) => editVersion(language, event.target.value)} />
              </div>
            ))}
          </div>
          <p className="field__hint" id={hintId}>
            {hidePhoto
              ? 'Edit either version before posting. Cash, documents and IDs are posted without a photo to keep claims fair and protect owners.'
              : 'Edit either version before posting. Copy the text, then copy the photo separately to paste both into Facebook.'}
          </p>

          {notice && (
            <p className="announcement-draft__notice" role={copyState === 'error' ? 'alert' : 'status'}>
              <Icon name={copyState === 'error' ? 'error' : 'info'} />
              {notice}
            </p>
          )}

          <div className="announcement-draft__actions" aria-busy={copying}>
            {[
              ['en', 'Copy English', 'English copied'],
              ['tl', 'Copy Filipino', 'Filipino copied'],
              ['both', 'Copy both', 'Both copied'],
              ...(hidePhoto ? [] : [['photo', 'Copy photo (PNG)', 'Photo copied']]),
            ].map(([action, idle, copied]) => {
              const busy = copyState === `${action}-copying`;
              const done = copyState === `${action}-copied`;
              const blocked = action === 'photo'
                ? !photoBlob
                : !textForAction(action).trim();
              return (
                <button key={action} type="button"
                  className={action === 'both' ? 'btn btn--filled' : 'btn'}
                  aria-disabled={copying || blocked}
                  onClick={() => handleCopy(action)}>
                  <Icon name={done ? 'check' : busy ? 'hourglass_top' : 'content_copy'} />
                  {done ? copied : busy ? 'Copying…' : idle}
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
