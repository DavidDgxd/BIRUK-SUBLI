import FieldLabel from './FieldLabel.jsx';
import {
  CLOSE_NOTE_MAX_LENGTH,
  LOST_REPORT_CLOSE_REASONS,
} from '../lib/lostReport.js';

/*
 * The reason picker shared by both close paths (US-44): the dashboard's
 * reference-code lookup and the open lost-report queue.
 *
 * `other` reveals the note the RPC requires, capped at the column's 280
 * characters. `firstRef` lets the caller move focus to the first radio when the
 * form appears, so keyboard users do not lose their place.
 */
export default function CloseReasonFieldset({
  name,
  reason,
  note,
  noteId,
  onReason,
  onNote,
  firstRef,
}) {
  return (
    <fieldset className="close-reason">
      <legend className="close-reason__legend">
        Why is this report closing?
      </legend>
      <div className="close-reason__options">
        {LOST_REPORT_CLOSE_REASONS.map((option, index) => (
          <label
            className="close-reason__option"
            key={option.id}
            htmlFor={`${name}-${option.id}`}
          >
            <input
              ref={index === 0 ? firstRef : undefined}
              id={`${name}-${option.id}`}
              type="radio"
              name={name}
              value={option.id}
              checked={reason === option.id}
              onChange={(event) => onReason(event.target.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>

      {reason === 'other' && (
        <div className="field close-reason__note">
          <FieldLabel htmlFor={noteId} required>
            Note
          </FieldLabel>
          <textarea
            id={noteId}
            className="field__control"
            rows={2}
            maxLength={CLOSE_NOTE_MAX_LENGTH}
            value={note}
            aria-describedby={`${noteId}-hint`}
            onChange={(event) => onNote(event.target.value)}
          />
          <p className="field__hint" id={`${noteId}-hint`}>
            A short reason the next officer can understand, up to{' '}
            {CLOSE_NOTE_MAX_LENGTH} characters.
          </p>
        </div>
      )}
    </fieldset>
  );
}
