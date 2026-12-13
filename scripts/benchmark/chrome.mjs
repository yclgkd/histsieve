// Run only against an unpacked build in a new, disposable Chrome profile.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const executable =
  process.env.CHROME_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "google-chrome");

function connect(child) {
  const pending = new Map();
  let buffer = "";
  let sequence = 0;
  child.stdio[4].setEncoding("utf8").on("data", (data) => {
    buffer += data;
    let end = buffer.indexOf("\0");
    while (end >= 0) {
      const { id, error, result } = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const request = pending.get(id);
      if (request) {
        pending.delete(id);
        clearTimeout(request.timer);
        if (error) request.reject(new Error(error.message));
        else request.resolve(result);
      }
      end = buffer.indexOf("\0");
    }
  });
  child.once("close", () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("Chrome closed before responding"));
    }
  });
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, 600_000);
      pending.set(id, { resolve, reject, timer });
      child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
}

export async function attach(call, targetId) {
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => call(method, params, sessionId);
  const evaluate = async (fn, ...args) => {
    const expression = `(${fn})(...${JSON.stringify(args)})`;
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return { send, evaluate };
}

async function extension(call, path) {
  const { id } = await call("Extensions.loadUnpacked", { path: resolve(path) });
  const base = `chrome-extension://${id}/`;
  const { targetId } = await call("Target.createTarget", { url: `${base}src/ui/popup/index.html` });
  const popup = await attach(call, targetId);
  for (let i = 0; i < 100; i++) {
    const { targetInfos } = await call("Target.getTargets");
    const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith(base));
    if (
      worker &&
      (await popup.evaluate(() => document.querySelector("#kwCount")?.textContent === "0"))
    ) {
      return { popup, worker: await attach(call, worker.targetId) };
    }
    await delay(50);
  }
  throw new Error("HistSieve did not start");
}

export async function withChrome(path, run, { input, output } = {}) {
  const profile = await mkdtemp(join(tmpdir(), "histsieve-bench-"));
  try {
    const history = join(profile, "Default", "History");
    if (input) {
      await mkdir(join(profile, "Default"));
      await copyFile(input, history);
    }
    const result = await launch({ path, profile }, run);
    if (output) await copyFile(history, output);
    return result;
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

async function launch({ path, profile }, run) {
  const child = spawn(
    executable,
    [
      "--headless",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  const closed = new Promise((resolve) => child.once("close", resolve));
  try {
    await once(child, "spawn");
    const call = connect(child);
    const { product } = await call("Browser.getVersion");
    const { popup, worker } = await extension(call, path);
    const result = await run({ product, popup, worker, call });
    await call("Browser.close");
    await closed;
    return result;
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
}
