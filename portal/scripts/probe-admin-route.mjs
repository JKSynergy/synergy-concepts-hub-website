// Read-only diagnostic: login as admin via real form (with hydration wait),
// visit /admin/operations + /admin/operations/provider-actions, capture
// URL, page text, and console/page errors. No mutations, no clicks on
// operational controls.
import { readFileSync } from "node:fs";

const BASE = "https://portal.synergyconceptshub.com";
const acc = JSON.parse(readFileSync(
  "E:\\SYSTEMS AND WEBSITES\\SCH_Website_Upload\\portal\\.prod-accounts.local.json", "utf8")).admin;

const list = await (await fetch("http://127.0.0.1:9231/json/list")).json();
const page = list.find((p) => p.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

const consoleMsgs = [];
ws.addEventListener("message", (evt) => {
  try {
    const m = JSON.parse(evt.data);
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type))
      consoleMsgs.push(`${m.params.type}: ${(m.params.args || []).map(a => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`);
    if (m.method === "Runtime.exceptionThrown")
      consoleMsgs.push(`exception: ${(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || "").slice(0, 300)}`);
    if (m.method === "Log.entryAdded" && ["error", "warning"].includes(m.params.entry.level))
      consoleMsgs.push(`log-${m.params.entry.level}: ${(m.params.entry.text || "").slice(0, 300)}`);
  } catch {}
});

let mid = 0;
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++mid;
  const t = setTimeout(() => reject(new Error(`Timeout ${method}`)), 30000);
  const h = (evt) => {
    try {
      const m = JSON.parse(evt.data);
      if (m.id === id) { clearTimeout(t); ws.removeEventListener("message", h); m.error ? reject(new Error(m.error.message)) : resolve(m.result); }
    } catch {}
  };
  ws.addEventListener("message", h);
  ws.send(JSON.stringify({ id, method, params }));
});
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }))?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Runtime.enable");
await send("Log.enable");
await send("Network.enable");
await send("Network.clearBrowserCookies");
await send("Page.navigate", { url: `${BASE}/login` });

// Wait for real hydration: submit button exists AND React attached (input has
// oninput handled — proxy: poll until window.__next_f exists and a React root).
for (let i = 0; i < 40; i++) {
  await sleep(500);
  const ready = await evalJs(`(() => {
    const b = document.querySelector('button[type="submit"]');
    if (!b) return false;
    // hydrated check: React 18+ sets internal props keys on DOM nodes
    return Object.keys(b).some(k => k.startsWith('__react')) || b.dataset.hydrated === '1' || !!window.next;
  })()`);
  if (ready) break;
}
await sleep(2000);

const filled = await evalJs(`(() => {
  const e = document.querySelector('input[type="email"]');
  const p = document.querySelector('input[type="password"]');
  const b = document.querySelector('button[type="submit"]');
  if (!e || !p || !b) return "missing-elements";
  const set = (el, v) => { const s = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set; s.call(el, v); el.dispatchEvent(new Event('input',{bubbles:true})); };
  set(e, ${JSON.stringify(acc.email)}); set(p, ${JSON.stringify(acc.password)}); b.click(); return "clicked";
})()`);
console.log("login form:", filled);

let url = "";
for (let i = 0; i < 90; i++) {
  await sleep(500);
  url = (await evalJs("window.location.href")) || "";
  if (!url.includes("/login")) break;
}
console.log("post-login URL:", url);
const loginErr = await evalJs("document.querySelector('[role=alert], .ux-form-error, .ux-login form')?.innerText ?? ''");
if (url.includes("/login")) console.log("login page text:", JSON.stringify(loginErr));

for (const path of ["/admin/operations", "/admin/operations/provider-actions"]) {
  await send("Page.navigate", { url: `${BASE}${path}` });
  let body = "";
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    url = (await evalJs("window.location.href")) || "";
    body = (await evalJs("document.querySelector('.ux-page')?.innerText ?? document.body?.innerText ?? ''")) || "";
    if (body.length > 50 && i > 10) { const b2 = await evalJs("document.querySelector('.ux-page')?.innerText ?? ''"); if (b2 === body) break; }
  }
  console.log(`\n=== ${path} ===`);
  console.log("final URL:", url);
  console.log("body length:", body.length);
  console.log("body head:", JSON.stringify(body.slice(0, 600)));
}

console.log("\n=== console errors/warnings ===");
for (const m of consoleMsgs.slice(0, 25)) console.log(m);
process.exit(0);
