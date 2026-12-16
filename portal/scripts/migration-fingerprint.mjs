// Fingerprints of reviewed migration files, independent of line endings.
//
// Git stores the migrations with LF line endings. With core.autocrlf=true (the Windows default
// here) a checkout writes CRLF, which changes the raw bytes but not the SQL. The fingerprint is
// therefore taken after turning CRLF into LF, so a Windows or a Unix checkout of the reviewed file
// gives the same value. Any other change, including a lone CR or a changed character, still fails.
// Recorded values are unchanged: they were taken from LF files, where the normalisation is a no-op.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function sha256Text(text) {
  return createHash("sha256").update(String(text).replace(/\r\n/g, "\n")).digest("hex");
}

export function sha256MigrationFile(file, dir = "supabase/migrations") {
  return sha256Text(readFileSync(resolve(dir, file), "utf8"));
}
