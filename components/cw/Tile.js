// Gradient icon tile used in page headers and panel headers (redesign).
// icon: a sprite name from components/cw/chartlib (rendered as #i-<name>). tone: blue | red | green | amber | violet | slate.
export default function Tile({ icon, tone = 'blue', size = 'md' }) {
  return (
    <span className={`tile tile-${tone} tile-${size}`} aria-hidden="true">
      <svg className="ic" viewBox="0 0 24 24"><use href={`#i-${icon}`} /></svg>
    </span>
  );
}

// Page title row: tile, kicker, heading and subtitle. Keeps the existing .ph layout classes.
export function PageTitle({ icon, tone, kicker, title, sub }) {
  return (
    <div className="ph-title">
      <Tile icon={icon} tone={tone} size="lg" />
      <div>
        {kicker && <div className="kicker">{kicker}</div>}
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
    </div>
  );
}
