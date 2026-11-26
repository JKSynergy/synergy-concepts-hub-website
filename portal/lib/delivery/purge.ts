// Remove a delivery's files from R2 and record it. SERVER ONLY.
// Used by the admin "Delete" action and by the daily cleanup job.

import type { SupabaseClient } from "@supabase/supabase-js";
import { abortMultipartUpload, deleteKeys, listKeys, type R2Config } from "@/lib/delivery/r2";
import { deliveryPrefix, DELIVERY_ABANDONED_UPLOAD_DAYS } from "@/lib/delivery/rules";
import { isUuid } from "@/lib/security/access";

type PurgeRow = { id: string; project_id: string; status: string; storage_prefix: string };

export async function purgeDeliveryStorage(admin: SupabaseClient, cfg: R2Config, d: PurgeRow): Promise<number> {
  // The prefix is rebuilt from ids and must match the stored one exactly, so a
  // bad row can never widen the delete to other deliveries.
  if (!isUuid(d.id) || !isUuid(d.project_id)) throw new Error("Invalid delivery");
  const prefix = deliveryPrefix(d.project_id, d.id);
  if (d.storage_prefix !== prefix) throw new Error("Delivery storage prefix mismatch");

  const { data: open } = await admin
    .from("delivery_files")
    .select("object_key, upload_id")
    .eq("delivery_id", d.id)
    .not("upload_id", "is", null);
  for (const f of open ?? []) {
    try {
      await abortMultipartUpload(cfg, f.object_key, f.upload_id as string);
    } catch {
      /* an upload that already expired is fine */
    }
  }

  const keys = (await listKeys(cfg, prefix)).filter((k) => k.startsWith(prefix));
  const removed = keys.length ? await deleteKeys(cfg, keys) : 0;

  const update: Record<string, unknown> = { purged_at: new Date().toISOString(), is_visible_to_client: false };
  if (d.status === "ready" || d.status === "uploading") update.status = "expired";
  const { error } = await admin.from("delivery_files").update({ upload_id: null }).eq("delivery_id", d.id);
  if (error) throw new Error("Could not update delivery files");
  const { error: e2 } = await admin.from("deliveries").update(update).eq("id", d.id);
  if (e2) throw new Error("Could not record the purge");
  return removed;
}

/** Deliveries whose files should now be removed from storage. */
export async function findDeliveriesToPurge(admin: SupabaseClient, now = new Date(), limit = 25): Promise<PurgeRow[]> {
  const iso = now.toISOString();
  const abandoned = new Date(now.getTime() - DELIVERY_ABANDONED_UPLOAD_DAYS * 86400_000).toISOString();
  const cols = "id, project_id, status, storage_prefix";
  const [expired, stale, deleted] = await Promise.all([
    admin.from("deliveries").select(cols).eq("status", "ready").lt("expires_at", iso).is("purged_at", null).limit(limit),
    admin.from("deliveries").select(cols).eq("status", "uploading").lt("created_at", abandoned).is("purged_at", null).limit(limit),
    admin.from("deliveries").select(cols).eq("status", "deleted").is("purged_at", null).limit(limit),
  ]);
  return [...(expired.data ?? []), ...(stale.data ?? []), ...(deleted.data ?? [])].slice(0, limit) as PurgeRow[];
}
