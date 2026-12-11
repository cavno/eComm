export type Caliber = 'settlement' | 'shipping';
export const CALIBER_NAMES: Record<Caliber, string> = { settlement: '结算口径', shipping: '发货口径' };

/** 口径切换开关（PRD v1.0 §17.3.2）：同一张表在结算 / 发货口径间即时切换。 */
export function CaliberToggle({ value, onChange }: { value: Caliber; onChange: (c: Caliber) => void }) {
  return (
    <span className="caliber-toggle" role="group" aria-label="核算口径">
      {(Object.keys(CALIBER_NAMES) as Caliber[]).map((c) => (
        <button key={c} type="button" className={c === value ? 'active' : ''} aria-pressed={c === value} onClick={() => onChange(c)}>
          {CALIBER_NAMES[c]}
        </button>
      ))}
    </span>
  );
}
