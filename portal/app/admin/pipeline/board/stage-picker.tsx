import Link from "next/link";

/** On small screens the board shows one stage at a time; this picks it. */
export default function BoardStagePicker({
  stages, current, hrefBase,
}: {
  stages: { value: string; label: string; count: number }[];
  current: string;
  hrefBase: string;
}) {
  const join = hrefBase.includes("?") ? "&" : "?";
  return (
    <nav className="ux-board-picker ux-statustabs" aria-label="Stage">
      {stages.map((s) => (
        <Link key={s.value} href={`${hrefBase}${join}stage=${s.value}`} aria-current={s.value === current ? "true" : undefined}
          className={s.value === current ? "is-on" : undefined}>
          {s.label}<span className="ux-count">{s.count}</span>
        </Link>
      ))}
    </nav>
  );
}
