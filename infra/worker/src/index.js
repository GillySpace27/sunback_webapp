// myheliograph.com router Worker.
//
// Static frontend (public/) is served by Workers Static Assets BEFORE this
// code runs. Everything else lands here:
//
//   /asset/data/*, /asset/config/*  → 404. The origin's catch-all /asset
//       mount would otherwise expose its raw-FITS download cache and SunPy
//       config publicly; nothing legitimate fetches them.
//   /asset/**  → proxied to Fly and cached at Cloudflare's edge. Fly is NOT
//       behind Cloudflare, so unlike the old Render setup (orange-to-orange,
//       which forced every request to origin) the edge cache works here.
//       Immutable images cache 30d; only 2xx is cached, so a 404 for a
//       not-yet-rendered hq_*.png is never frozen in front of the real file.
//   /api/og_card?…  → per-date share card, edge-cached like the thumb below.
//   /api/helioviewer_thumb?…  → proxied to Fly and edge-cached. The
//       wavelength-tile + gallery thumbnails are a fixed set of
//       (date, wavelength, scale, size) tuples shared by every visitor, so
//       caching by full URL turns 27 origin round-trips per landing (~3 MB,
//       and a cold-Fly wake on the first) into edge HITs for everyone after
//       the first. Deterministic historical frames → treat as immutable.
//   everything else (/api/**, /logs/stream, /shopify/*, /favicon.ico, …)
//       → transparent proxy to Fly (fetch streams bodies, so SSE + long
//       polls pass through).
//
// The cron trigger runs the Printify stale-draft sweep — see scheduled().
// Two more cron triggers run the site watch and the daily funnel digest
// (./monitor.js).

import { CRON_DIGEST, CRON_SITE_WATCH, runDigest, runSiteWatch } from "./monitor.js";

const IMMUTABLE_EXT = /\.(png|jpe?g|webp|gif|svg|avif)$/i;

function toOrigin(request, env, cf) {
  const origin = new URL(env.ORIGIN);
  const url = new URL(request.url);
  url.protocol = origin.protocol;
  url.host = origin.host;
  // Preserve method/headers/body; the browser Origin header passes through
  // untouched so the origin's ALLOWED_ORIGINS gate keeps working.
  const req = new Request(url, request);
  // One rewrite: traffic served from the worker's OWN hostname. The dev
  // worker answers on both dev.myheliograph.com and its workers.dev preview
  // URL — the fallback host actually used when a corporate proxy eats the
  // custom domain — and a page loaded from the preview URL sends that
  // hostname as Origin/Referer, which the API's ALLOWED_ORIGINS gate has
  // never heard of. Every thumb then 403s and the film runs on procedural
  // plasma forever (found 2026-08-25: a whole dev verification pass ran
  // against a Sun that was silently the fallback). Same-origin traffic is
  // ours by construction, so present it as the canonical domain. Third-party
  // Referers do not match the worker's own host and pass through untouched,
  // so hotlink blocking is unchanged.
  const own = new URL(request.url).origin;
  const canonical = (env.CANONICAL || "").replace(/\/$/, "");
  if (canonical && canonical !== own) {
    for (const h of ["origin", "referer"]) {
      const v = req.headers.get(h);
      if (v && (v === own || v.startsWith(own + "/"))) {
        req.headers.set(h, v.replace(own, canonical));
      }
    }
  }
  return fetch(req, cf ? { cf } : undefined);
}

function serveAsset(request, env) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/asset/data/") || pathname.startsWith("/asset/config/")) {
    return new Response("Not found", { status: 404 });
  }
  // Only cache successful responses. ttl=0 on 4xx/5xx means a transient
  // origin error or a pre-generation 404 is never cached in front of the
  // real asset the origin mints seconds later.
  const cf = IMMUTABLE_EXT.test(pathname)
    ? { cacheEverything: true, cacheTtlByStatus: { "200-299": 2592000, "300-599": 0 } }
    : { cacheEverything: true, cacheTtlByStatus: { "200-299": 60, "300-599": 0 } };
  return toOrigin(request, env, cf);
}

// Explicit edge cache for the thumbnail proxy. Keyed by full URL (so each
// date/wavelength/scale/size caches on its own); the cached copy has
// Vary/Set-Cookie stripped and a 30-day immutable TTL. Only 2xx is stored, so
// a transient origin error or a pre-generation failure is never frozen.
async function cacheThumb(request, env, ctx) {
  const cache = caches.default;
  const key = new Request(new URL(request.url).toString(), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;

  const resp = await toOrigin(request, env);
  if (resp.status >= 200 && resp.status < 300) {
    const headers = new Headers(resp.headers);
    headers.delete("Vary");
    headers.delete("Set-Cookie");
    headers.set("Cache-Control", "public, max-age=2592000, immutable");
    const cached = new Response(resp.clone().body, {
      status: resp.status, statusText: resp.statusText, headers,
    });
    ctx.waitUntil(cache.put(key, cached));
  }
  return resp;
}

// MH-18: a shared link that carries a day (?d=YYYY-MM-DD, optional &t= and
// &wl=) previews as THAT day's Sun. Validation here only has to make the
// values safe to echo into a URL; the origin (/api/og_card) owns the real
// rules and falls back to the static card for anything it rejects.
export function shareIdentity(search) {
  const q = new URLSearchParams(search);
  const d = q.get("d") || "";
  const t = q.get("t") || "12:00";
  const wl = q.get("wl") || "193";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t) || !/^\d{2,4}$/.test(wl)) return null;
  return { d, t, wl };
}

// MH-19: schema.org Product for a shared day. No price or offer: the store
// owns those and none is invented here. "<" is escaped so the JSON can never
// close the script element.
export function productJsonLd(id, origin) {
  const card = `${origin}/api/og_card?d=${id.d}&t=${encodeURIComponent(id.t)}&wl=${id.wl}`;
  const ld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: `My Heliogram: the Sun on ${id.d}`,
    description: `The real image of the Sun on ${id.d}, AIA ${id.wl} A, from NASA/SDO, printed as art.`,
    image: card,
    brand: { "@type": "Brand", name: "My Heliogram" },
    url: `${origin}/store/?d=${id.d}&t=${encodeURIComponent(id.t)}&wl=${id.wl}`,
  };
  return JSON.stringify(ld).replace(/</g, "\\u003c");
}

// Rewrites og:image, twitter:image and og:title on the HTML the Static Assets
// binding returns. Anything unexpected returns the page untouched.
function withShareMeta(resp, url) {
  const id = shareIdentity(url.search);
  const type = resp.headers.get("Content-Type") || "";
  if (!id || resp.status !== 200 || !type.includes("text/html")) return resp;
  const card = `${url.origin}/api/og_card?d=${id.d}&t=${encodeURIComponent(id.t)}&wl=${id.wl}`;
  const title = `My Heliogram: the Sun on ${id.d}`;
  const set = (value) => ({ element(e) { e.setAttribute("content", value); } });
  return new HTMLRewriter()
    .on('meta[property="og:image"]', set(card))
    .on('meta[name="twitter:image"]', set(card))
    .on('meta[property="og:title"]', set(title))
    .on("head", { element(e) {
      e.append(`<script type="application/ld+json" id="productJsonLd">${productJsonLd(id, url.origin)}</script>`, { html: true });
    } })
    .transform(resp);
}

// The dev tier lives on a real subdomain (dev.myheliograph.com), so it is
// exactly as crawlable as production unless told otherwise. This covers
// everything the worker proxies; the STATIC half is covered by the
// disallow-all robots.txt build-public.sh writes for dev builds, because
// Workers Static Assets serves those files before this code ever runs.
function noindex(resp) {
  const headers = new Headers(resp.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
}

// Baseline hardening for everything this Worker returns: the film at "/"
// (run_worker_first) and every proxied /api and /asset response. Static
// Assets responses never pass through here, so /store and the legal pages get
// the same two headers from public/_headers instead (copied by
// build-public.sh). Deliberately only the two that cannot break anything:
// Framing is limited to this origin: the only frames the site uses are its own
// Dimensional plate previews (same-origin), and third-party iframe embedding
// was dropped on 2026-08-10. HSTS starts at one day on purpose: it is cached by
// browsers and cannot be recalled, so raise it to 31536000 after a week of
// clean HTTPS, and never add includeSubDomains without auditing every
// subdomain. No CSP yet; it needs a real policy for GA4, Sentry, Helioviewer
// and fonts (QA sweep, 2026-09-14).
function secure(resp) {
  const headers = new Headers(resp.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  headers.set("Strict-Transport-Security", "max-age=86400");
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    if (env.IS_DEV === "1") {
      return secure(noindex(await handle(request, env, ctx)));
    }
    return secure(await handle(request, env, ctx));
  },

  async scheduled(event, env, ctx) {
    const cron = event && event.cron;
    if (cron === CRON_SITE_WATCH) {
      ctx.waitUntil(runSiteWatch(env).then(
        (r) => console.log(`site watch: ${r.problems.length ? r.problems.join("; ") : "ok"}`),
        (e) => console.log(`site watch failed (${(e && e.name) || "error"})`)));
      return;
    }
    if (cron === CRON_DIGEST) {
      ctx.waitUntil(runDigest(env));
      return;
    }
    // Reap abandoned [MOCKUP] Printify drafts. The held connection keeps
    // the scale-to-zero origin awake for the sweep; the TTL logic is
    // idempotent so retries/overlaps converge.
    ctx.waitUntil(
      fetch(`${env.ORIGIN}/api/printify/admin/sweep_mockup_drafts`, {
        method: "POST",
        headers: { "X-Admin-Key": env.ADMIN_KEY || "" },
      }).then(async (r) => console.log(`mockup sweep: ${r.status} ${await r.text()}`))
        .catch((e) => console.log(`mockup sweep failed: ${e}`))
    );
  },
};

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const { pathname } = url;
  // ?flat=1 — skip the film, go straight to the flat store.
  //
  // The 3D experience is the landing page, which means every visitor
  // otherwise pays for a WebGL bundle before seeing a product. This is the
  // documented bypass for traffic that should not: ad campaigns, email,
  // support links. Handled at the EDGE rather than in the film, so a
  // ?flat=1 click never downloads the film at all — a client-side forward
  // would defeat the entire point.
  //
  // `flat` is dropped and every other param survives, so
  // /?flat=1&d=2017-09-06&wl=171 lands on the store with its identity intact.
  // "/" is opted into run_worker_first (see wrangler.jsonc), so this code runs
  // for the root INSTEAD of Static Assets — which means it also has to hand
  // back the landing page itself when there is no bypass to honour.
  if (pathname === "/") {
    if (url.searchParams.get("flat") === "1") {
      const to = new URL(url);
      to.pathname = "/store/";   // canonical form; "/store" 307s again
      to.searchParams.delete("flat");
      return Response.redirect(to.toString(), 302);
    }
    return withShareMeta(await env.ASSETS.fetch(request), url);
  }
  // /store/ and /experience/ are opted into run_worker_first (wrangler.jsonc)
  // only so shared links can carry a per-date preview card (MH-18).
  if (pathname === "/store/" || pathname === "/experience/") {
    return withShareMeta(await env.ASSETS.fetch(request), url);
  }
  // The 3D experience lives at /experience/ (a directory index). Static Assets
  // only serves the trailing-slash form, so the bare /experience falls through
  // to here and would proxy to Fly (404). Redirect it to the canonical path.
  if (pathname === "/experience") {
    return Response.redirect(url.origin + "/experience/" + url.search, 301);
  }
  if (pathname === "/asset" || pathname.startsWith("/asset/")) {
    return serveAsset(request, env);
  }
  // Edge-cache the deterministic thumbnail proxy (GET only). The `cf`
  // cache option can't cache this — the origin sends `Vary: Origin` (from
  // its CORS gate), and Cloudflare treats any Vary other than
  // Accept-Encoding as uncacheable. The image is identical regardless of
  // Origin, so we cache explicitly with Vary stripped. The origin's Origin
  // gate still runs on every MISS (we only reach it then).
  if ((pathname === "/api/helioviewer_thumb" || pathname === "/api/og_card") && request.method === "GET") {
    return cacheThumb(request, env, ctx);
  }
  return toOrigin(request, env);
}
