import { useId } from 'react';
import Icon from './Icon.jsx';

/*
 * The private verification notes recorded at intake (#205), shown only to the
 * office holding the item so a claimant's description can be checked against
 * them. `state` is { notes } once loaded or { failed: true } when the read
 * failed; the caller renders nothing while it loads.
 */
export default function PrivateNotes({ state }) {
  const titleId = useId();
  return (
    <section className="private-notes" aria-labelledby={titleId}>
      <h2 id={titleId}>
        <Icon name="lock" />
        Private verification notes
      </h2>
      <p className="staff-tools__lead">
        Only your office sees these. Ask the claimant to describe the item
        before you compare.
      </p>
      {state.failed ? (
        <p className="private-notes__empty" role="status">
          The private notes could not load. Reload the page to try again.
        </p>
      ) : state.notes ? (
        <p className="private-notes__text">{state.notes}</p>
      ) : (
        <p className="private-notes__empty">No private notes were recorded.</p>
      )}
    </section>
  );
}
