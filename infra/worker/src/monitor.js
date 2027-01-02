// Site watch and daily funnel digest, run by the router Worker's cron
// triggers (wrangler.jsonc). Kept apart from index.js so the tests can load
// it with plain node (api/scripts/test_site_monitor.mjs).
//
// Site watch (CRON_SITE_WATCH, every 10 minutes): checks that the Worker can
// serve the store page and that the Fly API answers /api/health, and emails
// the operator when the site goes down and again when it is back. A stopped
// Fly machine is not "down": the health request wakes it, which is why each
// try waits up to 30 s and a failed try is retried once. Each check is a
// request, so it also wakes a stopped machine every 10 minutes.
//
// Email goes straight to Resend from the Worker, so it still works when the
// API server is the thing that is down. Worker settings:
//   RESEND_API_KEY  secret  (wrangler secret put RESEND_API_KEY)
//   ALERT_EMAIL     secret, the operator's address (a secret, not a var:
//                   wrangler.jsonc is in a public repository)
//   RESEND_FROM     optional sender, default "My Heliogram <onboarding@resend.dev>"
//   MONITOR         optional KV namespace binding. With it, the down email
//                   waits for DOWN_AFTER failed checks in a row and is sent
//                   once per outage, followed by one "back up" email.
//                   Without it the Worker keeps no memory between checks,
//                   so every failed check sends an email and none says
//                   the site is back.
//
// Daily digest (CRON_DIGEST, 14:07 UTC, 7:07 AM in Denver in winter): asks
// the API to email yesterday's funnel counts (api/funnel_routes.py).

export const CRON_SITE_WATCH = "*/10 * * * *";
export const CRON_DIGEST = "7 14 * * *";
export const DOWN_AFTER = 2;
const STATE_KEY = "site_watch";

export async function checkSite(env, fetchImpl = fetch, timeoutMs = 30000) {
  const problems = [];
  try {
    const r = await env.ASSETS.fetch(new Request("https://assets.invalid/store/"));
    if (!r.ok) problems.push(`the store page answered ${r.status}`);
  } catch (_e) {
    problems.push("the store page could not be served");
  }
  let ok = false;
  let last = "";
  for (let i = 0; i < 2 && !ok; i++) {
    try {
      const r = await fetchImpl(`${env.ORIGIN}/api/health`, {
        headers: { "User-Agent": "heliogram-site-watch/1" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      ok = r.ok;
      last = `answered ${r.status}`;
    } catch (e) {
      last = e && e.name === "TimeoutError"
        ? `did not answer within ${Math.round(timeoutMs / 1000)} s`
        : "could not be reached";
    }
  }
  if (!ok) problems.push(`the API server ${last}`);
  return problems;
}

export async function sendEmail(env, subject, text, fetchImpl = fetch) {
  const key = (env.RESEND_API_KEY || "").trim();
  const to = (env.ALERT_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!key || !to.length) {
    console.log("site watch: email skipped, RESEND_API_KEY or ALERT_EMAIL unset");
    return false;
  }
  try {
    const r = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: (env.RESEND_FROM || "").trim() || "My Heliogram <onboarding@resend.dev>",
        to,
        subject,
        text,
      }),
    });
    if (!r.ok) console.log(`site watch: email answered ${r.status}`);
    return r.ok;
  } catch (e) {
    // Log the kind of failure only; the message could carry request details.
    console.log(`site watch: email failed (${(e && e.name) || "error"})`);
    return false;
  }
}

async function readState(kv) {
  const fresh = { fails: 0, notified: false, since: null };
  if (!kv) return fresh;
  try {
    const raw = await kv.get(STATE_KEY);
    return raw ? { ...fresh, ...JSON.parse(raw) } : fresh;
  } catch (_e) {
    return fresh;
  }
}

export async function runSiteWatch(env, deps = {}) {
  const fetchImpl = deps.fetch || fetch;
  const now = new Date(deps.now || Date.now()).toISOString();
  const problems = await checkSite(env, fetchImpl, deps.timeoutMs);
  const kv = env.MONITOR;
  let state = await readState(kv);
  let email = null;
  const site = env.CANONICAL || "the site";
  if (problems.length) {
    state.fails += 1;
    state.since = state.since || now;
    if (!kv || (!state.notified && state.fails >= DOWN_AFTER)) {
      state.notified = true;
      email = {
        subject: `My Heliogram is down: ${problems[0]}`,
        text: `Checked ${site} at ${now} (UTC).\n\n` +
          problems.map((p) => `- ${p}`).join("\n") +
          `\n\nFailing since ${state.since}.` +
          (kv ? " You'll get one more email when it is back."
              : " No KV binding, so this repeats every 10 minutes while it lasts.") + "\n",
      };
    }
  } else {
    if (kv && state.notified) {
      email = {
        subject: "My Heliogram is back up",
        text: `${site} answered normally at ${now} (UTC), after failing since ${state.since}.\n`,
      };
    }
    state = { fails: 0, notified: false, since: null };
  }
  if (kv) {
    try { await kv.put(STATE_KEY, JSON.stringify(state)); } catch (_e) { /* next check retries */ }
  }
  const emailed = email ? await sendEmail(env, email.subject, email.text, fetchImpl) : false;
  return { problems, state, emailed };
}

export async function runDigest(env, fetchImpl = fetch) {
  try {
    const r = await fetchImpl(`${env.ORIGIN}/api/funnel/admin/digest`, {
      method: "POST",
      headers: { "X-Admin-Key": env.ADMIN_KEY || "" },
      signal: AbortSignal.timeout(60000),
    });
    console.log(`funnel digest: ${r.status}`);
    return r.status;
  } catch (e) {
    console.log(`funnel digest failed (${(e && e.name) || "error"})`);
    return 0;
  }
}
