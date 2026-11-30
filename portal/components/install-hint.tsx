"use client";

// "Add to home screen" for a gallery. On Android/Chrome it uses the browser's
// own install prompt; on iPhone it explains the Share menu step. Hidden once
// installed or dismissed (remembered in this browser only).

import { useEffect, useState } from "react";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const KEY = "sch-gallery-install-dismissed";

export function InstallHint() {
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone;
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(KEY) === "1";
    } catch {
      /* private mode */
    }
    if (standalone || dismissed) return;
    const ua = navigator.userAgent;
    const isIos = /iPhone|iPad|iPod/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS/.test(ua);
    if (isIos) {
      setIos(true);
      setHidden(false);
    }
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallEvent);
      setHidden(false);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* private mode */
    }
  };

  if (hidden) return null;
  return (
    <div className="ux-install" role="note" data-note="install">
      {prompt ? (
        <>
          <span>Keep this gallery on your phone like an app.</span>
          <button
            type="button"
            className="ux-textbtn"
            onClick={async () => {
              await prompt.prompt();
              await prompt.userChoice.catch(() => undefined);
              dismiss();
            }}
            data-action="install"
          >
            Add to home screen
          </button>
        </>
      ) : ios ? (
        <span>To keep this gallery on your iPhone like an app, tap <b>Share</b>, then <b>Add to Home Screen</b>.</span>
      ) : null}
      <button type="button" className="ux-install-x" onClick={dismiss} aria-label="Dismiss">×</button>
    </div>
  );
}
