// Server-side loader for the deliveries shown on a project page. SERVER ONLY.
// Reads run under the caller's own session, so row-level security decides
// what comes back (staff: everything; client: finished, published, unexpired
// deliveries on their own project). Thumbnail links are signed only for rows
// the database returned.

import type { createClient } from "@/lib/supabase/server";
import { presignUrl, r2Config } from "@/lib/delivery/r2";
import { deliveryThumbKey } from "@/lib/delivery/rules";
import type { Delivery, DeliveryFileView } from "@/lib/types";

const THUMB_LINK_SECONDS = 60 * 60 * 2;

export async function loadProjectDeliveries(
  supabase: Awaited<ReturnType<typeof createClient>>,
  projectId: string
): Promise<{ deliveries: Delivery[]; configured: boolean }> {
  const cfg = r2Config();
  const { data: rows, error } = await supabase
    .from("deliveries")
    .select("id, project_id, title, status, is_visible_to_client, file_count, total_bytes, created_at, ready_at, published_at, expires_at, purged_at")
    .eq("project_id", projectId)
    .neq("status", "deleted")
    .order("created_at", { ascending: false });
  if (error || !rows || rows.length === 0) return { deliveries: [], configured: !!cfg };

  const ids = rows.map((r) => r.id);
  const files: DeliveryFileView[] = [];
  // Page through files (PostgREST returns 1000 rows per request by default).
  for (let from = 0; from < 20000; from += 1000) {
    const { data } = await supabase
      .from("delivery_files")
      .select("id, delivery_id, project_id, relative_path, size_bytes, content_type, kind, thumb_key, status")
      .in("delivery_id", ids)
      .order("relative_path")
      .range(from, from + 999);
    if (!data || data.length === 0) break;
    for (const f of data) {
      const thumbOk = !!cfg && f.thumb_key === deliveryThumbKey(f.project_id, f.delivery_id, f.id);
      files.push({
        id: f.id,
        delivery_id: f.delivery_id,
        relative_path: f.relative_path,
        size_bytes: Number(f.size_bytes),
        content_type: f.content_type,
        kind: f.kind,
        status: f.status,
        thumb_url: thumbOk && cfg ? presignUrl(cfg, "GET", f.thumb_key!, { expiresIn: THUMB_LINK_SECONDS }) : null,
      });
    }
    if (data.length < 1000) break;
  }

  const byDelivery = new Map<string, DeliveryFileView[]>();
  for (const f of files) {
    const list = byDelivery.get(f.delivery_id) ?? [];
    list.push(f);
    byDelivery.set(f.delivery_id, list);
  }

  return {
    configured: !!cfg,
    deliveries: rows.map((r) => ({
      ...r,
      total_bytes: Number(r.total_bytes),
      files: byDelivery.get(r.id) ?? [],
    })) as Delivery[],
  };
}
