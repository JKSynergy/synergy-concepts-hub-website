"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ux/feedback";
import { setStageTransition } from "@/lib/actions/pipeline";
import { stageLabel } from "@/lib/pipeline/stages";
import type { TransitionRow } from "../data";

type Row = TransitionRow & { updated_by_name: string | null };

const KIND: Record<string, string> = {
  forward: "Forward", backward: "Back (note always required)", win: "Win", finish: "Close (always allowed)",
};

export default function TransitionsEditor({ rows, fromStages }: { rows: Row[]; fromStages: { value: string; label: string }[] }) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [busy, start] = useTransition();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [from, setFrom] = useState(fromStages[1]?.value ?? fromStages[0].value);

  function change(r: Row, allowed: boolean, noteRequired: boolean) {
    setError("");
    setPending(`${r.from_stage}>${r.to_stage}`);
    start(async () => {
      const res = await setStageTransition(r.from_stage, r.to_stage, allowed, noteRequired);
      setPending("");
      if (res.error) {
        setError(res.error);
        return;
      }
      toast(`${stageLabel(r.from_stage)} → ${stageLabel(r.to_stage)} ${allowed ? "permitted" : "not permitted"}${allowed && noteRequired ? " with a note" : ""}.`);
      router.refresh();
    });
  }

  const list = rows.filter((r) => r.from_stage === from);
  return (
    <>
      <div className="ux-statustabs" role="group" aria-label="From stage">
        {fromStages.map((s) => (
          <button key={s.value} type="button" aria-pressed={from === s.value} onClick={() => setFrom(s.value)}>From {s.label}</button>
        ))}
      </div>
      {error ? <div className="ux-notice ux-notice--error" role="alert">{error}</div> : null}
      <div className="ux-tablewrap">
        <table className="ux-table ux-table--stack">
          <thead>
            <tr><th>Move to</th><th>Kind</th><th>Permitted</th><th>Needs a note</th><th>Last changed</th></tr>
          </thead>
          <tbody>
            {list.map((r) => {
              const key = `${r.from_stage}>${r.to_stage}`;
              const locked = !r.adjustable;
              return (
                <tr key={key}>
                  <td>{stageLabel(r.to_stage)}</td>
                  <td data-label="Kind" className="ux-muted">{locked ? "Fixed rule" : KIND[r.kind]}</td>
                  <td data-label="Permitted">
                    <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                      <input type="checkbox" checked={r.allowed} disabled={locked || busy}
                        aria-label={`Permit ${stageLabel(r.from_stage)} to ${stageLabel(r.to_stage)}`}
                        onChange={(e) => change(r, e.target.checked, r.note_required)} />
                      {pending === key ? "Saving…" : r.allowed ? "Yes" : "No"}
                    </label>
                  </td>
                  <td data-label="Needs a note">
                    <input type="checkbox" checked={r.note_required} disabled={locked || busy || r.kind === "backward" || !r.allowed}
                      aria-label={`Require a note for ${stageLabel(r.from_stage)} to ${stageLabel(r.to_stage)}`}
                      onChange={(e) => change(r, r.allowed, e.target.checked)} />
                  </td>
                  <td data-label="Last changed" className="ux-muted" style={{ fontSize: 12 }}>
                    {r.updated_by_name ? `${r.updated_by_name}, ${new Date(r.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "Default"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
