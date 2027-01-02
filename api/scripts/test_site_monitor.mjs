// Site watch and digest trigger (infra/worker/src/monitor.js), with no network.
//
// Run: node api/scripts/test_site_monitor.mjs
//
// Covers: a healthy check sends nothing; with the MONITOR KV binding the down
// email waits for two failed checks, is sent once per outage and is followed
// by one "back up" email; without KV every failed check emails; a cold start
// that answers on the retry is not an outage; a missing Resend setting sends
// nothing; the cron strings in wrangler.jsonc match the ones scheduled()
// dispatches on. Resend and the API are fakes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CRON_DIGEST, CRON_SITE_WATCH, DOWN_AFTER, checkSite, runDigest, runSiteWatch,
} from "../../infra/worker/src/monitor.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const KEY = "re_secret_never_logged";

function kv() {
  const m = new Map();
  return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } };
}

function env(extra = {}) {
  return {
    ORIGIN: "https://origin.test",
    CANONICAL: "https://myheliogram.com",
    RESEND_API_KEY: KEY,
    ALERT_EMAIL: "owner@example.com",
    ASSETS: { fetch: async () => new Response("ok", { status: 200 }) },
    ...extra,
  };
}

// health: a list of answers for /api/health, one per call ("ok", a status
// number, or "down" for a network error); the last one repeats.
function fakeFetch(health) {
  const calls = { health: 0, emails: [] };
  const fn = async (url, init = {}) => {
    if (url.endsWith("/api/health")) {
      const a = health[Math.min(calls.health, health.length - 1)];
      calls.health += 1;
      if (a === "down") throw new TypeError("network");
      return new Response("{}", { status: a === "ok" ? 200 : a });
    }
    if (url === "https://api.resend.com/emails") {
      calls.emails.push(JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    }
    if (url.endsWith("/api/funnel/admin/digest")) {
      calls.digestKey = init.headers["X-Admin-Key"];
      return new Response("{}", { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fn, calls };
}

const tests = {
  async healthyCheckSendsNothing() {
    const f = fakeFetch(["ok"]);
    const r = await runSiteWatch(env({ MONITOR: kv() }), { fetch: f.fn, timeoutMs: 50 });
    assert.deepEqual(r.problems, []);
    assert.equal(f.calls.emails.length, 0);
  },

  async coldStartOnRetryIsNotAnOutage() {
    const f = fakeFetch(["down", "ok"]);
    const problems = await checkSite(env(), f.fn, 50);
    assert.deepEqual(problems, []);
    assert.equal(f.calls.health, 2);
  },

  async withKvOneDownEmailThenOneBackUp() {
    const store = kv();
    const down = fakeFetch(["down"]);
    const e = env({ MONITOR: store });
    for (let i = 0; i < DOWN_AFTER + 2; i++) {
      await runSiteWatch(e, { fetch: down.fn, timeoutMs: 50 });
    }
    assert.equal(down.calls.emails.length, 1, "one down email per outage");
    assert.match(down.calls.emails[0].subject, /down: the API server could not be reached/);
    assert.ok(!JSON.stringify(down.calls.emails).includes(KEY));
    const up = fakeFetch(["ok"]);
    await runSiteWatch(e, { fetch: up.fn, timeoutMs: 50 });
    await runSiteWatch(e, { fetch: up.fn, timeoutMs: 50 });
    assert.equal(up.calls.emails.length, 1);
    assert.equal(up.calls.emails[0].subject, "My Heliogram is back up");
  },

  async withKvOneBlipSendsNothing() {
    const e = env({ MONITOR: kv() });
    const f = fakeFetch([503, 503, "ok"]);
    await runSiteWatch(e, { fetch: f.fn, timeoutMs: 50 });
    await runSiteWatch(e, { fetch: f.fn, timeoutMs: 50 });
    assert.equal(f.calls.emails.length, 0);
  },

  async withoutKvEveryFailedCheckEmails() {
    const f = fakeFetch([500]);
    await runSiteWatch(env(), { fetch: f.fn, timeoutMs: 50 });
    await runSiteWatch(env(), { fetch: f.fn, timeoutMs: 50 });
    assert.equal(f.calls.emails.length, 2);
    assert.match(f.calls.emails[0].subject, /answered 500/);
  },

  async storePageFailureIsReported() {
    const f = fakeFetch(["ok"]);
    const e = env({ ASSETS: { fetch: async () => new Response("", { status: 404 }) } });
    const problems = await checkSite(e, f.fn, 50);
    assert.deepEqual(problems, ["the store page answered 404"]);
  },

  async missingResendSettingSendsNothing() {
    const f = fakeFetch([500]);
    const r = await runSiteWatch(env({ RESEND_API_KEY: "" }), { fetch: f.fn, timeoutMs: 50 });
    assert.equal(r.emailed, false);
    assert.equal(f.calls.emails.length, 0);
  },

  async digestCallsTheAdminEndpoint() {
    const f = fakeFetch(["ok"]);
    assert.equal(await runDigest(env({ ADMIN_KEY: "adm" }), f.fn), 200);
    assert.equal(f.calls.digestKey, "adm");
  },

  async cronStringsMatchWrangler() {
    const text = readFileSync(join(ROOT, "infra", "worker", "wrangler.jsonc"), "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    const cfg = JSON.parse(text);
    const crons = cfg.triggers.crons;
    assert.ok(crons.includes(CRON_SITE_WATCH), crons);
    assert.ok(crons.includes(CRON_DIGEST), crons);
    assert.deepEqual(cfg.env.dev.triggers.crons, [], "dev runs no watch");
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    await fn();
    console.log("PASS", name);
  } catch (e) {
    failed += 1;
    console.log("FAIL", name, "-", e.message);
  }
}
console.log(failed ? `test_site_monitor: ${failed} FAILED` : `test_site_monitor: ${Object.keys(tests).length} passed`);
process.exit(failed ? 1 : 0);
