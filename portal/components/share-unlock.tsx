"use client";

// The password screen in front of a protected share link.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { unlockShare } from "@/lib/actions/deliveries";

export function ShareUnlock({ token }: { token: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="ux-unlock"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!password) return;
        setBusy(true);
        setError("");
        const res = await unlockShare(token, password);
        setBusy(false);
        if (res.error) setError(res.error);
        else router.refresh();
      }}
    >
      <p className="ux-gal-kicker">Private gallery</p>
      <h1>Enter the password</h1>
      <p className="ux-muted">The person who shared this gallery set a password. Ask them for it if you don&apos;t have it.</p>
      <label className="ux-field">
        <span>Password</span>
        <input className="ux-input" type="password" autoFocus autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} data-field="share-password" />
      </label>
      {error && <p className="ux-unlock-error" role="alert">{error}</p>}
      <button type="submit" className="ux-btn ux-btn--primary" disabled={busy || !password} data-action="unlock-share">
        {busy ? "Checking…" : "Open gallery"}
      </button>
    </form>
  );
}
