'use client';
import Tile from './Tile';
import { fmtN } from './format';

// Saved-view cards (redesign): a row of count cards that switch the list's view.
// items: [{ key, label, n, icon, tone, alert }]. alert colours the number red when it is above zero.
// The active card is lifted and ringed. Counts show "—" until they arrive.
export default function ViewCards({ items, value, onChange, label = 'Views' }) {
  return (
    <div className="vcards" role="tablist" aria-label={label}>
      {items.map((v) => {
        const on = value === v.key;
        return (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={on}
            className={`vcard${on ? ' on' : ''}${v.alert && v.n > 0 ? ' alert' : ''}`}
            onClick={() => onChange(v.key)}
          >
            <Tile icon={v.icon} tone={v.tone} size="md" />
            <span className="vcard-t">
              <b>{fmtN(v.n)}</b>
              <span>{v.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

// A filter shown as a chip: icon, label and the current value, with a native select over it
// (so phones get their own picker and keyboard use is the browser's).
export function FilterChip({ icon, label, value, onChange, options, allLabel = 'All' }) {
  const current = options.find((o) => o.value === value);
  return (
    <label className={`fchip${value ? ' set' : ''}`}>
      {icon && <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href={`#i-${icon}`} /></svg>}
      <span className="fchip-l">{label}:</span>
      <span className="fchip-v">{current ? current.label : allLabel}</span>
      <svg className="fchip-c" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" /></svg>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}
