"use client";

import { BUSINESS_UNITS } from "@/lib/business-units";

export type PickedBusiness = { business: string; services: string | null; is_primary: boolean };

/**
 * The four Synergy businesses, each with a tick, the services being considered,
 * and one primary. Ticking the first business makes it primary.
 */
export default function BusinessPicker({ value, onChange }: { value: PickedBusiness[]; onChange: (v: PickedBusiness[]) => void }) {
  const find = (code: string) => value.find((b) => b.business === code);

  function toggle(code: string, on: boolean) {
    if (on) {
      const next = [...value, { business: code, services: null, is_primary: value.length === 0 }];
      onChange(next);
    } else {
      const removed = value.filter((b) => b.business !== code);
      if (removed.length > 0 && !removed.some((b) => b.is_primary)) removed[0] = { ...removed[0], is_primary: true };
      onChange(removed);
    }
  }

  return (
    <div className="ux-bizpick" role="group" aria-label="Synergy businesses">
      {BUSINESS_UNITS.map((u) => {
        const b = find(u.code);
        return (
          <div key={u.code} className="ux-bizpick-row">
            <input
              type="checkbox" id={`biz-${u.code}`} checked={Boolean(b)}
              onChange={(e) => toggle(u.code, e.target.checked)}
            />
            <label htmlFor={`biz-${u.code}`}>{u.name}</label>
            <input
              className="ux-input" aria-label={`Services from ${u.name}`} placeholder={b ? "Services being considered" : ""}
              disabled={!b} maxLength={1000} value={b?.services ?? ""}
              onChange={(e) => onChange(value.map((x) => (x.business === u.code ? { ...x, services: e.target.value } : x)))}
            />
            <label className="ux-muted" style={{ visibility: b ? "visible" : "hidden" }}>
              <input
                type="radio" name="primary-business" checked={Boolean(b?.is_primary)} disabled={!b}
                onChange={() => onChange(value.map((x) => ({ ...x, is_primary: x.business === u.code })))}
              />{" "}
              Primary
            </label>
          </div>
        );
      })}
    </div>
  );
}
