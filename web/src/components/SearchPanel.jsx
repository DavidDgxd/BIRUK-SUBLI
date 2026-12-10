import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Icon from './Icon.jsx';

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_QUERY_LENGTH = 200;

/*
 * Public search entry point (no account required).
 *
 * On submit it navigates to /search with:
 *   - ?q=<text>        free text, English, Filipino or Ilokano
 *   - location.state.photo = File (optional, lost on page reload)
 * The results page owns synonym expansion, embedding and ranking.
 *
 * `compact` renders the query field, search button and photo control so the
 * results page can offer an editable search bar without the full helper copy.
 * It keeps the current office/date filters and photo when the query is changed.
 */
export default function SearchPanel({
  initialQuery = '',
  initialPhoto = null,
  compact = false,
  focusToken = 0,
  onBeforeSearch,
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fileInputRef = useRef(null);
  const attachButtonRef = useRef(null);
  const queryInputRef = useRef(null);
  const [query, setQuery] = useState(initialQuery);
  const [photo, setPhoto] = useState(null); // newly selected { file, url }
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const [error, setError] = useState('');

  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  // Keep the field in step when the URL query changes (for example after the
  // results page applies a filter and re-renders).
  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  // The results page can ask for the field after "Search again".
  useEffect(() => {
    if (focusToken > 0) {
      queryInputRef.current?.focus();
      queryInputRef.current?.select();
    }
  }, [focusToken]);

  // A new results-page photo starts a fresh editing session, so a removal made
  // against the previous photo no longer applies.
  useEffect(() => {
    setPhotoRemoved(false);
  }, [initialPhoto]);

  // Release the preview URL when the photo is replaced, removed or unmounted.
  useEffect(() => {
    if (!photo) return undefined;
    return () => URL.revokeObjectURL(photo.url);
  }, [photo]);

  // A photo carried over from the dashboard lives in location.state, not in
  // this component, so give it a preview URL until it is removed or replaced.
  const [initialPhotoUrl, setInitialPhotoUrl] = useState('');
  useEffect(() => {
    if (!initialPhoto || photo || photoRemoved) {
      setInitialPhotoUrl('');
      return undefined;
    }

    const url = URL.createObjectURL(initialPhoto);
    setInitialPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [initialPhoto, photo, photoRemoved]);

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
    setPhotoRemoved(false);
  }

  function removePhoto() {
    setPhoto(null);
    setPhotoRemoved(true);
    attachButtonRef.current?.focus();
  }

  function handleSubmit(event) {
    event.preventDefault();
    const text = query.trim();
    const submittedPhoto =
      photo?.file ?? (compact && !photoRemoved ? initialPhoto : null);

    if (!text && !submittedPhoto) {
      setError('Describe your item or add a photo to search.');
      queryInputRef.current?.focus();
      return;
    }

    const params = compact
      ? new URLSearchParams(searchParams)
      : new URLSearchParams();
    if (text) params.set('q', text);
    else params.delete('q');
    // The results page adds filters still waiting to be applied, or cancels
    // the search when they are invalid and it has shown why.
    if (compact && onBeforeSearch?.(params) === false) return;

    navigate(
      { pathname: '/search', search: params.toString() },
      { state: submittedPhoto ? { photo: submittedPhoto } : undefined },
    );
  }

  function clearQuery() {
    setQuery('');
    queryInputRef.current?.focus();
  }

  const describedBy = error ? `${hintId} ${errorId}` : hintId;
  const hasPhoto = Boolean(photo || (!photoRemoved && initialPhoto));
  // The chip shows the photo picked here, or the one carried in from the
  // dashboard until it is removed.
  const shownPhoto =
    photo ??
    (!photoRemoved && initialPhoto && initialPhotoUrl
      ? { file: initialPhoto, url: initialPhotoUrl }
      : null);

  if (compact) {
    return (
      <form
        className="search-inline"
        role="search"
        aria-label="Search held items"
        onSubmit={handleSubmit}
        noValidate
      >
        <label className="visually-hidden" htmlFor={inputId}>
          Search held items
        </label>
        <div
          className={`search-inline__field${error ? ' is-invalid' : ''}`}
        >
          <Icon
            name="search"
            className="search-inline__loupe"
            size={18}
            strokeWidth={1.5}
          />
          <input
            id={inputId}
            ref={queryInputRef}
            className="search-inline__input"
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            maxLength={MAX_QUERY_LENGTH}
            placeholder="Search for a different item…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (error) setError('');
            }}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? 'true' : undefined}
          />
          {query && (
            <button
              type="button"
              className="icon-btn search-inline__clear"
              onClick={clearQuery}
              aria-label="Clear search text"
            >
              <Icon name="close" size={18} strokeWidth={1.5} />
            </button>
          )}
        </div>
        <button
          type="submit"
          className="btn btn--primary search-inline__submit"
        >
          <Icon name="search" size={17} strokeWidth={1.5} />
          <span>Search</span>
        </button>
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
          className="btn search-inline__attach"
          ref={attachButtonRef}
          onClick={() => fileInputRef.current?.click()}
        >
          <Icon name="photo_camera" size={16} strokeWidth={1.5} />
          <span>{hasPhoto ? 'Change photo' : 'Add photo'}</span>
        </button>
        {shownPhoto && (
          <div className="photo-chip search-inline__photo">
            <img
              className="photo-chip__img"
              src={shownPhoto.url}
              alt="Preview of the photo you selected"
              width="48"
              height="48"
              decoding="async"
            />
            <p className="photo-chip__name">
              {shownPhoto.file.name}
              <small>Used to match similar items</small>
            </p>
            <button
              type="button"
              className="icon-btn"
              onClick={removePhoto}
              aria-label="Remove photo"
            >
              <Icon name="close" />
            </button>
          </div>
        )}
        <div className="search-inline__error-slot" aria-live="polite">
          {error && (
            <p className="search__error" id={errorId}>
              <Icon name="error" size={18} strokeWidth={1.5} />
              {error}
            </p>
          )}
        </div>
      </form>
    );
  }

  return (
    <section className="search" aria-label="Search held items">
      <form
        role="search"
        aria-label="Search held items"
        onSubmit={handleSubmit}
        noValidate
      >
        <label className="field__label" htmlFor={inputId}>
          Describe the item
        </label>

        <div className="search-console">
          <div className={`search-console__field${error ? ' is-invalid' : ''}`}>
            <Icon
              name="search"
              className="search-console__loupe"
              size={18}
              strokeWidth={1.5}
            />
            <input
              id={inputId}
              ref={queryInputRef}
              className="search__input"
              type="search"
              enterKeyHint="search"
              autoComplete="off"
              maxLength={MAX_QUERY_LENGTH}
              placeholder="e.g., umbrella left at the UB Cardinals Gym, wallet along the Main Building hall..."
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                if (error) setError('');
              }}
              aria-describedby={describedBy}
              aria-invalid={error ? 'true' : undefined}
            />
            {query && (
              <button
                type="button"
                className="icon-btn search__clear"
                onClick={clearQuery}
                aria-label="Clear search text"
              >
                <Icon name="close" size={18} strokeWidth={1.5} />
              </button>
            )}
          </div>

          <div className="search-console__actions">
            <button
              type="submit"
              className="btn btn--primary search-console__submit"
            >
              <Icon name="search" size={17} strokeWidth={1.5} />
              <span>Search</span>
            </button>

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
              className="search-console__attach"
              ref={attachButtonRef}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon
                name="photo_camera"
                size={14}
                strokeWidth={1.5}
                className="search-console__camera"
              />
              <span>{hasPhoto ? 'Change photo' : 'Add photo'}</span>
            </button>
          </div>
        </div>

        <p className="search__hint" id={hintId}>
          Colour, brand, or unique marks help. English, Filipino, or Ilokano is
          fine.
        </p>

        <div aria-live="polite">
          {error && (
            <p className="search__error" id={errorId}>
              <Icon name="error" size={18} strokeWidth={1.5} />
              {error}
            </p>
          )}
        </div>

        {shownPhoto && (
          <div className="photo-chip">
            <img
              className="photo-chip__img"
              src={shownPhoto.url}
              alt="Preview of the photo you selected"
              width="48"
              height="48"
              decoding="async"
            />
            <p className="photo-chip__name">
              {shownPhoto.file.name}
              <small>Used to match similar items</small>
            </p>
            <button
              type="button"
              className="icon-btn"
              onClick={removePhoto}
              aria-label="Remove photo"
            >
              <Icon name="close" />
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
