// The film's campaign helpers (web3d/src/lib/campaign.ts):
// 1. its holiday windows are the store banner's windows, word for word;
// 2. campaignTags keeps only the three utm keys, capped at 64 characters;
// 3. holidayLine picks the window by America/Denver wall clock.
// Run: node api/scripts/test_film_campaign.mjs
// CAMPAIGN_TS overrides the path (used to prove the test fails).
// Parts 2 and 3 import the .ts file, which needs a node that strips types
// (22.18 or newer); on an older node they are reported as skipped.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tsPath = process.env.CAMPAIGN_TS || path.join(here, "..", "..", "web3d", "src", "lib", "campaign.ts");
const ts = readFileSync(tsPath, "utf8");
const store = readFileSync(path.join(here, "..", "solar-archive.js"), "utf8")
  .match(/\/\/ HOLIDAY-BANNER-BEGIN[\s\S]*?\/\/ HOLIDAY-BANNER-END/);
assert.ok(store, "store banner block markers not found");

const windows = (s) => [...s.matchAll(/from:\s*"([^"]+)",\s*to:\s*"([^"]+)",\s*text:\s*"([^"]+)"/g)]
  .map((m) => m.slice(1).join(" | "));
const want = windows(store[0]);
assert.ok(want.length >= 2, "no windows read from the store banner block");
assert.deepStrictEqual(windows(ts), want, "film holiday windows differ from the store banner");

let mod = null;
try {
  mod = await import(pathToFileURL(tsPath).href);
} catch (e) {
  if (e && e.code !== "ERR_UNKNOWN_FILE_EXTENSION") throw e;
  console.log("test_film_campaign: windows match; tag and clock cases SKIPPED (node " + process.version + " cannot import .ts)");
}
if (mod) {
  const { campaignTags, holidayLine } = mod;
  assert.deepStrictEqual(campaignTags(""), []);
  assert.deepStrictEqual(
    campaignTags("?utm_source=bluesky&utm_medium=social&utm_campaign=holiday26&d=2024-05-10&evil=1"),
    [["utm_source", "bluesky"], ["utm_medium", "social"], ["utm_campaign", "holiday26"]]);
  assert.deepStrictEqual(campaignTags("?utm_source=" + "x".repeat(200)), [["utm_source", "x".repeat(64)]]);
  assert.deepStrictEqual(campaignTags("?utm_source=&utm_term=a"), []);
  const T1 = want[0].split(" | ")[2], T2 = want[1].split(" | ")[2];
  // 2026-12-04T23:30 MST = 2026-12-05T06:30Z: still the sale, by Denver time.
  assert.strictEqual(holidayLine(new Date(Date.UTC(2026, 11, 5, 6, 30))), T1);
  assert.strictEqual(holidayLine(new Date(Date.UTC(2026, 11, 5, 7, 30))), T2);
  assert.strictEqual(holidayLine(new Date(Date.UTC(2026, 10, 26, 12, 0))), null);
  assert.strictEqual(holidayLine(new Date(Date.UTC(2026, 11, 25, 12, 0))), null);
  // The gift card line links the Shopify gift card product, as the store banner does.
  const gw = mod.holidayWindow(new Date(Date.UTC(2026, 11, 15, 2, 0)));
  assert.ok(gw && gw.link && gw.link.href.startsWith("https://shop.myheliogram.com/products/my-heliogram-gift-card?"),
    "film gift card line has no gift card link");
  console.log("test_film_campaign: OK");
}
