// Regenerate the README screenshots.
//
//   npm --prefix web run screenshots
//
// Builds the demo's image and starts it with docker compose, under a name of its own and on a
// free port, stilled at one moment: its jails, bans and logs are invented, and the same on every
// run. Then walks the interface in headless Chromium over the DevTools protocol and writes the
// PNGs in docs/screenshots. Everything it starts is stopped on the way out.
//
//   SCALE=2      device pixels per CSS pixel
//   THEME=light  or dark
//   OUT=dir      where the PNGs land, so a look at dark need not overwrite the committed set
//   ONLY=a,b     just these shots
//   NOTES=0      without the notes
//   TIMEOUT=30   seconds a shot may take before the run gives up, cleaning up as it goes
//
// Needs node, docker with compose, and Chromium or Chrome.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { crc32, inflateSync } from "node:zlib";

import { Browser, findChromium, waitFor } from "../cdp.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const work = mkdtempSync(join(tmpdir(), "f2b-shots-"));

const SCALE = Number(process.env.SCALE ?? 2);
const THEME = process.env.THEME ?? "light";
const OUT = process.env.OUT ?? join(root, "docs", "screenshots");
const ONLY = (process.env.ONLY ?? "").split(",").filter(Boolean);
const NOTES = process.env.NOTES !== "0";
const TIMEOUT = Number(process.env.TIMEOUT ?? 30);

// The moment the demo is stilled at, and the moment the page's clock starts from on every load.
const MOMENT = "2026-03-14T15:00:00Z";
// The admin the stand-in engine makes, which nothing else does.
const ADMIN = { name: "demo", password: "demodemo" };

// Names for what is started here, unique to the run so two never trip over each other.
const name = `f2b-shots-${randomBytes(3).toString("hex")}`;
const image = `${name}:demo`;
const port = await free();
const BASE = `http://f2b.localhost:${port}`;
const env = {
  ...process.env,
  DEMO_PORT: String(port),
  DEMO_IMAGE: image,
  F2B_DEMO_AT: MOMENT,
};
const compose = [
  "compose",
  "-p",
  name,
  "-f",
  join(root, "demo", "compose.yml"),
];

let up = false;
let browser;
function cleanup() {
  browser?.close();
  if (up) {
    spawnSync("docker", [...compose, "down", "--volumes", "--remove-orphans"], {
      stdio: "ignore",
      env,
      timeout: 120_000,
    });
    spawnSync("docker", ["image", "rm", image], {
      stdio: "ignore",
      timeout: 60_000,
    });
  }
  // Chromium is still writing its profile as it exits.
  rmSync(work, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 300,
  });
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));
process.on("SIGTERM", () => process.exit(1));

const step = (message) => console.log(`==> ${message}`);
function die(message, detail) {
  console.error(message);
  if (detail) console.error(detail);
  process.exit(1);
}

function run(command, args, options = {}) {
  try {
    return execFileSync(command, args, {
      stdio: "pipe",
      encoding: "utf8",
      env,
      ...options,
    });
  } catch (err) {
    die(
      `${command} ${args.join(" ")} failed`,
      [err.stdout, err.stderr].join("\n"),
    );
  }
}

/** A port nothing on this machine is listening on, a moment ago. */
function free() {
  return new Promise((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
}

// --- the demo ------------------------------------------------------------------------------

const chromium = findChromium();
if (!chromium) die("No Chromium or Chrome found; set CHROMIUM to one.");
mkdirSync(OUT, { recursive: true });

step(`building and starting the demo, stilled at ${MOMENT}`);
up = true;
// The image is built from the checkout, Go and the interface both, which takes a while the
// first time; the build is given ten minutes, and the start two.
run("docker", [...compose, "build"], { timeout: 600_000 });
run(
  "docker",
  [...compose, "up", "--detach", "--wait", "--wait-timeout", "120"],
  { timeout: 150_000 },
);

// --- the browser ---------------------------------------------------------------------------

browser = await Browser.launch({
  chromium,
  // Not a fixed one: another browser already on it would be driven instead.
  port: await free(),
  profile: join(work, "chrome"),
  base: BASE,
});
await browser.scheme(THEME);
await browser.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
await browser.send("Emulation.setLocaleOverride", { locale: "en-US" });
// Each page's clock starts at the demo's moment, so every "ago" and "in" it draws is the same on
// every run. Times the server keeps of its own, a file's, are later: those read "just now".
await browser.send("Page.addScriptToEvaluateOnNewDocument", {
  source: `(() => {
    const Real = Date;
    const shift = ${Date.parse(MOMENT)} - Real.now();
    globalThis.Date = class extends Real {
      constructor(...args) {
        if (args.length === 0) super(Real.now() + shift);
        else super(...args);
      }
      static now() {
        return Real.now() + shift;
      }
    };
  })()`,
});
// Without the Headless, which is what a page reading the agent would otherwise say.
const agent = (await browser.eval("navigator.userAgent")).replace(
  "HeadlessChrome",
  "Chrome",
);
await browser.send("Emulation.setUserAgentOverride", { userAgent: agent });

step(`signing in at ${BASE}`);
await browser.load(`${BASE}/login`);
const status = await browser.eval(
  `fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(${JSON.stringify(ADMIN)}) }).then((r) => r.status)`,
);
if (status !== 204) die(`signing in answered ${status}`);

// --- the shots -----------------------------------------------------------------------------

/** What the shot under way is waiting for, which is what it says when it runs out of time. */
let awaiting = "";

/** Polls f until it holds, saying what for. The shot's own time limit is what ends it. */
function until(what, f) {
  awaiting = what;
  return waitFor(f, TIMEOUT * 4);
}

/** Everything drawn: fonts in, nothing still loading, pictures decoded. */
async function settled() {
  await until("the fonts", () =>
    browser.eval("document.fonts.ready.then(() => true)"),
  );
  await until("what is loading", () =>
    browser.eval(`document.querySelector(".dummy") === null`),
  );
  await until("the pictures to decode", () =>
    browser.eval(
      "[...document.images].every((i) => i.complete && i.naturalWidth > 0)",
    ),
  );
  await sleep(400);
}

/** Presses the element matching selector whose words are text, or the first. */
const click = (selector, text) =>
  browser.eval(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => ${text === undefined ? "true" : `e.textContent.trim() === ${JSON.stringify(text)}`});
    if (!el) throw new Error("nothing to click: " + ${JSON.stringify(text ?? selector)});
    el.click();
    return true;
  })()`);

/** The region an element takes with its notes, and a margin, inside the window. */
const around = (selector, margin = 16) =>
  browser.eval(`(() => {
    const rects = [document.querySelector(${JSON.stringify(selector)}), ...document.querySelectorAll("[data-note]")]
      .map((el) => el.getBoundingClientRect());
    const x = Math.max(0, Math.min(...rects.map((r) => r.left)) - ${margin});
    const y = Math.max(0, Math.min(...rects.map((r) => r.top)) - ${margin});
    const right = Math.min(innerWidth, Math.max(...rects.map((r) => r.right)) + ${margin});
    const bottom = Math.min(innerHeight, Math.max(...rects.map((r) => r.bottom)) + ${margin});
    return { x, y, width: right - x, height: bottom - y };
  })()`);

/**
 * Popovers over the page, each pointing at what it explains.
 *
 * A note is { at, text?, last?, say, side, dx?, dy?, width? }: at is a selector, text picks the
 * one whose words include it, and last the last of them rather than the first, for a list that
 * shows its end. The popover goes on that side of it, nudged by dx and dy, with an arrow on the
 * edge facing it. Shown as a popover, because a dialog is in the top layer and anything else is
 * drawn under it.
 */
const annotate = (notes) =>
  browser.eval(`(() => {
    const notes = ${JSON.stringify(notes)};
    const dark = matchMedia("(prefers-color-scheme: dark)").matches;
    const ground = dark ? "#f4f4f5" : "#1d1d20", ink = dark ? "#18181b" : "#fafafa";
    const host = document.createElement("div");
    host.popover = "manual";
    host.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none";
    document.body.append(host);
    host.showPopover();
    for (const n of notes) {
      const all = [...document.querySelectorAll(n.at)].filter((el) => !n.text || el.textContent.includes(n.text));
      const target = n.last ? all.at(-1) : all[0];
      if (!target) throw new Error("no " + n.at + (n.text ? " saying " + n.text : ""));
      const r = target.getBoundingClientRect();
      const box = document.createElement("div");
      box.dataset.note = "";
      box.textContent = n.say;
      box.style.cssText = "position:absolute;max-width:" + (n.width ?? 240) + "px;padding:7px 11px;border-radius:9px;" +
        "background:" + ground + ";color:" + ink + ";font:500 13px/1.35 system-ui,sans-serif;" +
        "box-shadow:0 1px 2px rgb(0 0 0 / 0.12),0 8px 24px rgb(0 0 0 / 0.18)";
      host.append(box);
      const b = box.getBoundingClientRect();
      const gap = 10;
      let x = { right: r.right + gap, left: r.left - gap - b.width }[n.side] ?? r.left + r.width / 2 - b.width / 2;
      let y = { below: r.bottom + gap, above: r.top - gap - b.height }[n.side] ?? r.top + r.height / 2 - b.height / 2;
      x = Math.min(innerWidth - b.width - 10, Math.max(10, x + (n.dx ?? 0)));
      y = Math.min(innerHeight - b.height - 10, Math.max(10, y + (n.dy ?? 0)));
      box.style.left = x + "px";
      box.style.top = y + "px";
      // A square turned half over, on the edge that faces the target and level with its middle.
      const arrow = document.createElement("div");
      const along = (from, size, mid) => Math.min(size - 14, Math.max(14, mid - from));
      const horizontal = n.side === "right" || n.side === "left";
      const at = horizontal ? along(y, b.height, r.top + r.height / 2) : along(x, b.width, r.left + r.width / 2);
      arrow.style.cssText = "position:absolute;width:10px;height:10px;background:" + ground + ";transform:rotate(45deg);" +
        (horizontal ? "top:" + (at - 5) + "px;" + (n.side === "right" ? "left:-4px" : "right:-4px")
                    : "left:" + (at - 5) + "px;" + (n.side === "below" ? "top:-4px" : "bottom:-4px"));
      box.append(arrow);
    }
    return true;
  })()`);

/**
 * Everything at rest: the caret hidden and every transition and animation finished, which would
 * otherwise differ from run to run.
 */
const still = () =>
  browser.eval(`(() => {
    const style = document.createElement("style");
    style.textContent =
      "*, ::before, ::after { caret-color: transparent !important; transition: none !important; }";
    document.head.append(style);
    // One that never ends cannot be finished: it is drawn as it starts.
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().endTime === Infinity) animation.cancel();
      else animation.finish();
    }
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));
  })()`);

/** Opens a page and waits for what says it is drawn. */
async function page(path, what, ready) {
  await browser.open(path);
  await until(what, () => browser.eval(ready));
}

const filter = "/config/filters/cookie-snitches.local";

// Each shot brings the interface to a page and is taken there; then does what it says after,
// whether or not it was taken, since the next one may start where it left off. A shot is the
// whole window unless it names an element, which is photographed alone; phone takes it as a
// phone does.
const shots = [
  {
    name: "overview",
    window: [1280, 900],
    go: () =>
      page(
        "/",
        "the chart and the jails",
        `!!document.querySelector("svg") && document.body.textContent.includes("cookie-snitches")`,
      ),
  },
  {
    name: "bans",
    window: [1280, 900],
    go: () =>
      page(
        "/bans",
        "the bans in force",
        `document.querySelectorAll("table tbody tr, ul li").length > 3`,
      ),
  },
  {
    name: "history",
    window: [1280, 900],
    go: () =>
      page(
        "/history",
        "the history",
        `document.querySelectorAll("table tbody tr, ul li").length > 3`,
      ),
  },
  {
    name: "config",
    window: [1280, 900],
    go: () =>
      page(
        "/config",
        "the files",
        `document.body.textContent.includes("cookie-snitches.local")`,
      ),
  },
  {
    name: "filter",
    window: [1280, 1360],
    go: async () => {
      await page(
        filter,
        "the filter and its log",
        `document.querySelectorAll('button[aria-label="Start a failregex from this line"]').length > 0`,
      );
      await click("button", "Run fail2ban-regex");
      await until("fail2ban-regex's verdicts", () =>
        browser.eval(
          `!!document.querySelector('[role=group][aria-label=Show]')`,
        ),
      );
    },
    // The picker has a shot of its own; here, what the lines say.
    notes: [
      {
        at: "[role=group][aria-label=Show]",
        say: "Each line, as fail2ban-regex judged it",
        side: "right",
        width: 320,
      },
      {
        at: 'button[aria-label="Start a failregex from this line"]',
        last: true,
        say: "Starts a failregex from the line",
        side: "left",
      },
    ],
  },
  {
    name: "picker",
    window: [1100, 900],
    element: "dialog[open]",
    go: async () => {
      await page(
        filter,
        "the filter",
        `!!document.querySelector('button[aria-label^="Lines from"]')`,
      );
      await click('button[aria-label^="Lines from"]');
      await until("the logs to pick from", () =>
        browser.eval(
          `[...document.querySelectorAll("dialog[open] li button")].some((b) => b.textContent.includes("/data/logs"))`,
        ),
      );
    },
    then: () =>
      browser.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      }),
  },
  {
    name: "log",
    window: [1280, 800],
    go: () =>
      page(
        "/log",
        "fail2ban's log",
        `document.body.textContent.includes("Server ready")`,
      ),
  },
  {
    name: "phone",
    window: [390, 844],
    phone: true,
    go: () =>
      page(
        "/",
        "the overview",
        `!!document.querySelector("svg") && document.body.textContent.includes("cookie-snitches")`,
      ),
  },
];

step(`photographing at ${SCALE}x, ${THEME}`);
for (const shot of shots) {
  if (ONLY.length && !ONLY.includes(shot.name)) continue;
  // A step waiting on something that never comes would otherwise wait forever.
  awaiting = "";
  const limit = setTimeout(
    () =>
      die(
        `${shot.name} took more than ${TIMEOUT} seconds${awaiting ? `, waiting for ${awaiting}` : ""}`,
      ),
    TIMEOUT * 1000,
  );
  await browser.viewport(...shot.window, SCALE, shot.phone);
  await shot.go();
  await settled();
  awaiting = "the page to come to rest";
  await still();
  if (NOTES && shot.notes) await annotate(shot.notes);
  const clip = shot.element ? await around(shot.element) : undefined;
  const file = join(OUT, `${shot.name}.png`);
  const png = stamp(await browser.png(clip), SCALE);
  const before = existsSync(file) ? readFileSync(file) : null;
  if (before && alike(before, png, SCALE)) {
    // The same picture, kept; its metadata brought up to date if the stamp has changed.
    const restamped = stamp(before, SCALE);
    if (!restamped.equals(before)) writeFileSync(file, restamped);
    console.log(`  ${shot.name}.png, unchanged`);
  } else {
    writeFileSync(file, png);
    console.log(`  ${shot.name}.png`);
  }
  await shot.then?.();
  clearTimeout(limit);
}

step(`done: ${OUT}`);
process.exit(0);

/**
 * The density a PNG was drawn at, said the two ways a macOS screenshot says it: a pHYs chunk,
 * and an EXIF block with the same resolution in inches, which is what some of the system reads
 * instead. A 2x capture says 144 dpi, and a viewer that reads it shows it at the size it was on
 * screen rather than twice that.
 */
function stamp(png, scale) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const dpi = 72 * scale;
  const phys = Buffer.alloc(9);
  phys.writeUInt32BE(Math.round(dpi / 0.0254), 0);
  phys.writeUInt32BE(Math.round(dpi / 0.0254), 4);
  phys[8] = 1; // the unit is the metre

  // A big-endian TIFF header and one directory of three entries: XResolution and YResolution,
  // each a rational stored after the directory, and ResolutionUnit, 2 being the inch.
  const exif = Buffer.alloc(66);
  exif.write("MM", 0, "latin1");
  exif.writeUInt16BE(42, 2);
  exif.writeUInt32BE(8, 4);
  exif.writeUInt16BE(3, 8);
  const entry = (at, tag, type, value) => {
    exif.writeUInt16BE(tag, at);
    exif.writeUInt16BE(type, at + 2);
    exif.writeUInt32BE(1, at + 4);
    if (type === 3) exif.writeUInt16BE(value, at + 8);
    else exif.writeUInt32BE(value, at + 8);
  };
  entry(10, 0x011a, 5, 50);
  entry(22, 0x011b, 5, 58);
  entry(34, 0x0128, 3, 2);
  exif.writeUInt32BE(0, 46); // no next directory
  for (const at of [50, 58]) {
    exif.writeUInt32BE(dpi, at);
    exif.writeUInt32BE(1, at + 4);
  }

  // After IHDR, which is always first, and in place of any already there.
  const parts = [png.subarray(0, 8)];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (type !== "pHYs" && type !== "eXIf") parts.push(png.subarray(at, end));
    if (type === "IHDR") parts.push(chunk("pHYs", phys), chunk("eXIf", exif));
    at = end;
  }
  return Buffer.concat(parts);
}

/**
 * Whether two captures are one picture, give or take the rasteriser.
 *
 * A Chromium update redraws the edges of letters a pixel over here and there, all over the
 * picture, which pixel by pixel reads as a change. Compared instead block by block, 8 by 8 CSS
 * pixels, by average colour: a letter that moved inside its block leaves the average where it
 * was, and a changed word, icon or colour moves it by far more than 24 of 255.
 */
function alike(before, after, scale) {
  const a = decode(before);
  const b = decode(after);
  if (
    !a ||
    !b ||
    a.width !== b.width ||
    a.height !== b.height ||
    a.channels !== b.channels
  ) {
    return false;
  }
  const size = 8 * scale;
  for (let top = 0; top < a.height; top += size) {
    for (let left = 0; left < a.width; left += size) {
      for (let c = 0; c < a.channels; c++) {
        let sum = 0;
        let n = 0;
        for (let y = top; y < Math.min(top + size, a.height); y++) {
          for (let x = left; x < Math.min(left + size, a.width); x++) {
            const at = (y * a.width + x) * a.channels + c;
            sum += a.pixels[at] - b.pixels[at];
            n++;
          }
        }
        if (Math.abs(sum) / n > 24) return false;
      }
    }
  }
  return true;
}

/** The pixels of an 8-bit, non-interlaced RGB or RGBA PNG, which is what Chromium writes. */
function decode(png) {
  let width, height, channels;
  const data = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) return null;
    }
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c =
        x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let value = raw[line + x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = value & 255;
    }
  }
  return { width, height, channels, pixels };
}
