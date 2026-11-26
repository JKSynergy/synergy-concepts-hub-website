// Pure layout helpers for delivery galleries (sets and the justified grid).

/** The folder every path shares, with a trailing slash ("" if none). */
export function commonFolder(paths: string[]): string {
  if (paths.length === 0) return "";
  const first = paths[0].split("/");
  if (first.length < 2) return "";
  const top = first[0];
  return paths.every((p) => p.startsWith(`${top}/`)) ? `${top}/` : "";
}

/** The set a file belongs to: its first subfolder, or "Highlights" for loose files. */
export function setOf(path: string, common: string): string {
  const rest = common && path.startsWith(common) ? path.slice(common.length) : path;
  const parts = rest.split("/");
  return parts.length > 1 ? parts[0] : "Highlights";
}

/** Sets in first-seen order. Empty when everything is in one folder. */
export function gallerySets(paths: string[]): { name: string; count: number }[] {
  const common = commonFolder(paths);
  const counts = new Map<string, number>();
  for (const p of paths) {
    const s = setOf(p, common);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  if (counts.size < 2) return [];
  return [...counts.entries()].map(([name, count]) => ({ name, count }));
}

export type JustifiedItem = { id: string; ratio: number };
export type JustifiedRow = { height: number; items: { id: string; width: number }[] };

/**
 * Lay photos out in rows that fill the width exactly, keeping every photo's
 * shape (no cropping). The last row keeps the target height.
 */
export function justifiedRows(items: JustifiedItem[], width: number, target: number, gap: number): JustifiedRow[] {
  const rows: JustifiedRow[] = [];
  let row: JustifiedItem[] = [];
  let ratioSum = 0;
  const flush = (last: boolean) => {
    if (!row.length) return;
    const free = width - gap * (row.length - 1);
    let h = last ? Math.min(target, free / ratioSum) : free / ratioSum;
    h = Math.max(1, h);
    const widths = row.map((it) => Math.floor(it.ratio * h));
    if (!last) widths[widths.length - 1] += free - widths.reduce((a, w) => a + w, 0); // absorb rounding
    rows.push({ height: Math.round(h), items: row.map((it, i) => ({ id: it.id, width: widths[i] })) });
    row = [];
    ratioSum = 0;
  };
  for (const it of items) {
    const r = Number.isFinite(it.ratio) && it.ratio > 0 ? Math.min(Math.max(it.ratio, 0.3), 4) : 1.5;
    row.push({ id: it.id, ratio: r });
    ratioSum += r;
    if (ratioSum * target + gap * (row.length - 1) >= width) flush(false);
  }
  flush(true);
  return rows;
}
