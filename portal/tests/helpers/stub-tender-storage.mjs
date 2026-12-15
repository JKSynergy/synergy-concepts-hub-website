// In-memory stand-in for the service-role storage client used by lib/actions/tenders.ts.
// Records every call so tests can check that signed URLs are created only after the role
// check, that rejected objects are removed, and that downloads use 60-second URLs.
export const store = new Map(); // `${bucket}/${path}` -> Uint8Array
export const calls = [];
export function __reset() { store.clear(); calls.length = 0; }
/** Simulate the browser upload to a signed URL. */
export function __put(bucket, path, bytes) { store.set(`${bucket}/${path}`, bytes); }

export function createAdminClient() {
  return {
    storage: {
      from(bucket) {
        return {
          async createSignedUploadUrl(path) {
            calls.push({ op: "signedUpload", bucket, path });
            return { data: { path, token: `token-${path}` }, error: null };
          },
          async download(path) {
            calls.push({ op: "download", bucket, path });
            const b = store.get(`${bucket}/${path}`);
            return b ? { data: new Blob([b]), error: null } : { data: null, error: { message: "not found" } };
          },
          async remove(paths) {
            calls.push({ op: "remove", bucket, paths });
            for (const p of paths) store.delete(`${bucket}/${p}`);
            return { data: paths, error: null };
          },
          async createSignedUrl(path, expiresIn, opts) {
            calls.push({ op: "signedUrl", bucket, path, expiresIn, download: opts?.download });
            return { data: { signedUrl: `https://storage.example.test/${bucket}/${path}?expires=${expiresIn}` }, error: null };
          },
        };
      },
    },
    from() { throw new Error("tables are not used through the service client in tender actions"); },
  };
}
