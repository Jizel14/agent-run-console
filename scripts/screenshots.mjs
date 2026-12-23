// Takes screenshots of a running console with headless Chrome (DevTools protocol, no extra dependency).
// Usage: node scripts/screenshots.mjs <out-dir> [url]   USER_TOKEN is read from the environment.
// Exits with an error if the browser reported one (failed script, CSP violation, uncaught exception).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = process.argv[2] ?? "docs/img";
const url = process.argv[3] ?? "http://127.0.0.1:18790";
const token = process.env.USER_TOKEN;
if (!token) throw new Error("set USER_TOKEN");
mkdirSync(out, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "console-chrome-"));
const chrome = spawn(process.env.CHROME ?? "google-chrome", [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

const problems = [];
try {
  const portFile = join(profile, "DevToolsActivePort");
  for (let i = 0; !existsSync(portFile); i++) {
    if (i > 100) throw new Error("Chrome did not start");
    await sleep(100);
  }
  await sleep(200);
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));

  let next = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) return waiting.get(message.id)?.(message);
    if (message.method === "Runtime.exceptionThrown") problems.push(message.params.exceptionDetails.text);
    const entry = message.params?.entry;
    // The 401 before signing in is expected.
    if (message.method === "Log.entryAdded" && entry.level === "error" && !entry.text.includes("401")) problems.push(entry.text);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) =>
    (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;

  for (const domain of ["Page", "Runtime", "Log"]) await send(`${domain}.enable`);
  await send("Page.navigate", { url });
  await sleep(800);
  const status = await evaluate(
    `fetch("/v1/session",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:${JSON.stringify(token)}})}).then(r=>r.status)`,
  );
  if (status !== 200) throw new Error(`login failed: ${status}`);

  async function shot(name, path, { width = 1280, height = 800, scheme = "light", before } = {}) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await send("Page.navigate", { url: url + path });
    await sleep(1200);
    if (before) {
      await evaluate(before);
      await sleep(500);
    }
    const overflow = await evaluate("document.documentElement.scrollWidth - innerWidth");
    if (overflow > 0) problems.push(`${name}: page is ${overflow}px wider than the window`);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    console.log(`${join(out, `${name}.png`)}`);
  }

  const research = await evaluate(`fetch("/v1/runs?agent=research").then(r=>r.json()).then(b=>b.runs[0]?.id)`);
  if (!research) throw new Error("run the demo script first");
  const pick = `[...document.querySelectorAll(".timeline button")].find(b=>b.textContent.includes("web.fetch_page")).click()`;
  await shot("runs", "/", { height: 520 });
  await shot("run-detail", `/runs/${research}`, { height: 1000, before: pick });
  if (process.env.ALL) {
    await shot("runs-dark", "/", { scheme: "dark", height: 520 });
    await shot("detail-dark", `/runs/${research}`, { scheme: "dark", height: 1000, before: pick });
    await shot("runs-mobile", "/", { width: 375, height: 812 });
    await shot("detail-mobile", `/runs/${research}`, { width: 375, height: 1500 });
    await shot("approvals", "/approvals", { height: 600 });
    await shot("approvals-review", "/approvals", {
      height: 900,
      before: `[...document.querySelectorAll("button")].find(b=>b.textContent==="Review to approve")?.click()`,
    });
  }
  socket.close();
} finally {
  chrome.kill();
  await new Promise((r) => (chrome.exitCode === null ? chrome.once("exit", r) : r()));
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (problems.length) {
  console.error("browser problems:\n" + problems.join("\n"));
  process.exit(1);
}
