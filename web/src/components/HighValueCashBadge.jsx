import Icon from './Icon.jsx';

/*
 * Marks cash of at least PHP 1,000.00 (US-46). The stash is generated from the
 * stored amount on the server; this badge only renders the flag on staff
 * surfaces. Public pages never receive it.
 */
export default function HighValueCashBadge({ className = '' }) {
  return (
    <span className={`cash-badge ${className}`.trim()}>
      <Icon name="payments" size={16} />
      High value
    </span>
  );
}
