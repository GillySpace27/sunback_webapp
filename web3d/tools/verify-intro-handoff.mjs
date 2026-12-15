// Verifier for the intro's handoff to the film (Option B, 2026-12-15).
//
// Plays the intro in headless Chrome and samples every animation frame from
// Begin until 2 s after the intro is gone: where the 3D Sun is on screen
// (lib/sunOnScreen.ts), where the CSS Sun is, how opaque the layers are, and
// whether the film's controls are showing. Then it checks three things:
//
//   frozen   the Sun the visitor can see never stands still for more than
//            FROZEN_MAX_MS between take-off and the landing
//   swap     while the CSS Sun and the 3D Sun are both visible, the 3D disc is
//            small (radius under SWAP_MAX_VMIN of the short side), so the swap
//            of one picture for the other cannot be read
//   chrome   the film's controls stay hidden until the intro's layers have
//            gone transparent, instead of appearing in the same fade
//
// It reads lib/sunOnScreen.ts by importing the module from the Vite dev
// server, so it runs against `npm run dev`, not a built site:
//
//   cd web3d && npm run dev -- --port 5179 &
//   node tools/verify-intro-handoff.mjs http://127.0.0.1:5179
//
// Like the other tools here it drives a real Chrome: on a Mac the default
// path below, elsewhere set CAPTURE_CHROME_PATH.
//
// Exit 0 when all three pass. Not a substitute for watching it on a real
// device: this measures positions, not how the motion feels.
import { chromium } from "playwright-core";

const BASE = (process.argv[2] || "http://127.0.0.1:5179").replace(/\/+$/, "");
const FROZEN_MAX_MS = 300;
const SWAP_MAX_VMIN = 0.07;
// Software WebGL is slow at full size; a smaller window samples more frames.
const [W, H] = (process.env.VIEWPORT || "1280x800").split("x").map(Number);

const browser = await chromium.launch({
  executablePath: process.env.CAPTURE_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
// no-preference on purpose: headless Chrome can report reduced motion, and
// reduced motion takes the plain fade, which this is not testing.
const page = await browser.newPage({ viewport: { width: W, height: H }, reducedMotion: "no-preference" });
page.on("pageerror", (e) => console.error(`  [pageerror] ${e.message}`));
await page.goto(`${BASE}/?intro=1`, { waitUntil: "load" });
await page.waitForSelector(".pro-begin");
// let the scene draw its first frames under the intro
await page.waitForFunction(async () => (await import("/src/lib/sunOnScreen.ts")).sunOnScreen.r > 0, null, { timeout: 60000, polling: 250 });
await page.waitForTimeout(3000);

await page.evaluate(async () => {
  const { sunOnScreen } = await import("/src/lib/sunOnScreen.ts");
  const log = [];
  window.__handoffLog = log;
  const t0 = performance.now();
  let goneAt = 0;
  const op = (el) => (el ? +getComputedStyle(el).opacity : 0);
  const tick = () => {
    const now = performance.now() - t0;
    const pro = document.querySelector(".prologue");
    const sun = document.querySelector(".pro-sun");
    const world = document.querySelector(".pro-world");
    const space = document.querySelector(".pro-space");
    const mast = document.querySelector(".masthead");
    const rect = sun?.getBoundingClientRect();
    const proOp = op(pro);
    // how much of the canvas the intro's own background hides: an opaque
    // black .prologue (the old fallback) or the sky / black space layers
    const bgOpaque = pro && getComputedStyle(pro).backgroundColor !== "rgba(0, 0, 0, 0)";
    const cover = pro ? proOp * Math.max(bgOpaque ? 1 : 0, op(world), getComputedStyle(space).display === "none" ? 0 : op(space)) : 0;
    const sunVis = pro && sun ? proOp * op(sun) : 0;
    log.push({
      t: now,
      phase: pro?.dataset.phase ?? "gone",
      r: sunOnScreen.r, x: sunOnScreen.x, y: sunOnScreen.y,
      cx: rect ? rect.x + rect.width / 2 : 0, cy: rect ? rect.y + rect.height / 2 : 0, cr: rect ? rect.width / 2 : 0,
      sunVis, cover,
      chrome: mast && getComputedStyle(mast).visibility !== "hidden" ? op(mast) : 0,
    });
    if (!pro && !goneAt) goneAt = now;
    if (!goneAt || now - goneAt < 2000) requestAnimationFrame(tick);
    else window.__handoffDone = true;
  };
  requestAnimationFrame(tick);
});
await page.click(".pro-begin");
await page.waitForFunction(() => window.__handoffDone, null, { timeout: 120000, polling: 500 });
const log = await page.evaluate(() => window.__handoffLog);
await browser.close();

const vmin = Math.min(W, H);
const takeoff = log.find((s) => s.phase === "fly")?.t ?? 0;
const gone = log.find((s) => s.phase === "gone")?.t ?? log.at(-1).t;
// The landing: the last frame where the 3D Sun was still growing noticeably
// (the camera flying in), or, when the camera never flies (the old cross-fade),
// the moment the intro is gone.
let landed = 0;
for (let i = 1; i < log.length; i++) if (log[i].t > takeoff && log[i].r - log[i - 1].r > 0.3) landed = log[i].t;
if (!landed) landed = gone;

// frozen: the visible Sun (the CSS one while it is showing, else the 3D one)
let still = 0, worstStill = 0, lastKey = null, lastT = takeoff;
for (const s of log) {
  if (s.t < takeoff || s.t > landed) continue;
  const css = s.sunVis > 0.5;
  const key = css ? [s.cx, s.cy, s.cr] : [s.x, s.y, s.r];
  const moved = !lastKey || key.some((v, i) => Math.abs(v - lastKey[i]) > 0.05);
  still = moved ? 0 : still + (s.t - lastT);
  worstStill = Math.max(worstStill, still);
  lastKey = key; lastT = s.t;
}

// swap: both Suns visible at once (CSS one showing, and the canvas showing through)
let swapR = 0;
for (const s of log) if (s.sunVis > 0.05 && s.cover < 0.95 && s.t >= takeoff) swapR = Math.max(swapR, s.r);

// chrome: controls showing before the camera has landed
let chromeEarly = 0;
for (const s of log) if (s.chrome > 0.05 && s.t < landed && s.t >= takeoff) chromeEarly = Math.max(chromeEarly, s.t);

const frames = log.filter((s) => s.t >= takeoff && s.t <= landed).length;
const rows = [
  ["frozen", worstStill <= FROZEN_MAX_MS, `longest still stretch ${worstStill.toFixed(0)} ms (max ${FROZEN_MAX_MS})`],
  ["swap", swapR <= SWAP_MAX_VMIN * vmin, `3D Sun radius during the swap ${swapR.toFixed(0)} px (max ${(SWAP_MAX_VMIN * vmin).toFixed(0)})`],
  ["chrome", chromeEarly === 0, chromeEarly ? `controls visible at ${(chromeEarly - takeoff).toFixed(0)} ms after take-off, before the landing` : "controls hidden until the landing"],
];
console.log(`take-off at ${takeoff.toFixed(0)} ms, landed at ${landed.toFixed(0)} ms, ${frames} frames sampled in between`);
for (const [name, ok, why] of rows) console.log(`${ok ? "PASS" : "FAIL"} ${name.padEnd(7)} ${why}`);
process.exit(rows.every((r) => r[1]) ? 0 : 1);
