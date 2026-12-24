/* ===============================================================
   Solar Archive — Poe Canvas App

   Loaded as an ES module from index.html (<script type="module">).
   Modules are strict-mode by default and have their own top-level
   scope, so the old (function () { … })(); IIFE wrapper that used
   to fence this file is now redundant — the module boundary does
   the same job. As we extract slices into sibling .js files this
   file gradually shrinks; for now it still hosts the bulk of the
   app while we move pieces out one commit at a time.
   =============================================================== */

import { state, defaultMockupManifest, setDefaultMockupManifest, defaultMockupEntry } from "./state.js";
import { PRODUCTS, FEATURED_PRODUCT_IDS, PRODUCT_CATEGORY_ORDER } from "./products.js";
import { PRINTIFY_COLOR_HEX, hexForColorName, variantColorOption } from "./colors.js";
import { drawProductMockup, getEffectiveAspectRatio, initMockups, buildVariantUploadCanvas } from "./mockups.js";
import { setupFeedback } from "./feedback.js";
import { recordStatEvent, recordFunnelStep, addStatsBadge, productsByPopularity, initStats } from "./stats.js";
import { saveDesignLocally, initBundler } from "./bundler.js";
// MOLTEN RECORD motion engine. Safe to import unconditionally: it pulls the
// GSAP/Lenis bundle with a dynamic import inside a try/catch, so a missing or
// broken vendor directory leaves the store on its phase-1 CSS experience
// rather than taking the page down.
import { initMotion, scrollToTarget, refreshTriggers, sunSurge, initInteractions } from "./motion.js";
// MH-12: which failures earn the one automatic retry after a cold start.
import { gatewayError, isWakeFailure, retryOnceAfterWake } from "./waking.js";
// MH-16: buyer text for the error codes in api/errors.py.
import { buyerMessage } from "./messages.js";
import { lookFilters, newestDayThumbUrl, compareLabels } from "./editor_compare.js";
import { eventTicks, eventRings } from "./day_scrub.js";
import { canvasLabel, renderObservationCard } from "./observation_card.js";

    // ── Telemetry: Sentry + Google Analytics 4 ───────────────────
    // LAUNCH-READINESS fix (workflow wx5fi2brl, no-error-reporting +
    // no-analytics). Both gated by user consent via the cookie banner
    // (cookieBannerAccept localStorage flag); GA4 also gated by env-
    // configured measurement-id placeholder. Sentry kicks in regardless
    // of analytics consent because crash reports don't contain personal
    // data and aid in basic operability (matches Sentry's PII-aware
    // defaults). Both behind env vars so deploys without keys just
    // skip silently.
    var _GA_MEASUREMENT_ID = window.GA_MEASUREMENT_ID || "";  // set via inline script in index.html or window inject
    var _SENTRY_DSN = window.SENTRY_DSN || "";
    var _COOKIE_CONSENT_KEY = "sunback.cookieConsent";  // values: "accept" | "decline" | unset
    function _cookieConsentState() {
      try { return localStorage.getItem(_COOKIE_CONSENT_KEY) || ""; }
      catch (_e) { return ""; }
    }
    function _initSentry() {
      if (!_SENTRY_DSN || window._sentryInited) return;
      var s = document.createElement("script");
      s.src = "https://browser.sentry-cdn.com/7.119.0/bundle.min.js";
      s.crossOrigin = "anonymous";
      s.onload = function () {
        try {
          if (window.Sentry && window.Sentry.init) {
            window.Sentry.init({
              dsn: _SENTRY_DSN,
              tracesSampleRate: 0.0,  // crash-only, no perf tracing on free tier
              replaysSessionSampleRate: 0,
              replaysOnErrorSampleRate: 0,
              autoSessionTracking: false,
            });
            window._sentryInited = true;
          }
        } catch (_e) {}
      };
      document.head.appendChild(s);
    }
    function _initGA4() {
      if (!_GA_MEASUREMENT_ID || window._ga4Inited) return;
      if (_cookieConsentState() !== "accept") return;
      var s = document.createElement("script");
      s.async = true;
      s.src = "https://www.googletagmanager.com/gtag/js?id=" + _GA_MEASUREMENT_ID;
      document.head.appendChild(s);
      window.dataLayer = window.dataLayer || [];
      window.gtag = function () { window.dataLayer.push(arguments); };
      window.gtag("js", new Date());
      window.gtag("config", _GA_MEASUREMENT_ID, { anonymize_ip: true });
      window._ga4Inited = true;
    }
    // Sentry now ALSO waits for consent (reviewer M7). Pre-consent
    // crashes are lost in the gap, but the privacy / cookie banner copy
    // promises we don't load third-party telemetry until accept and
    // shipping Sentry by default broke that promise.
    if (_cookieConsentState() === "accept") _initSentry();

    // Even without Sentry, capture client-side errors locally so they
    // surface in the browser console as a single tagged line — much
    // easier to share in a screenshot when a user reports a bug.
    window.addEventListener("error", function (e) {
      try {
        console.warn("[solar-archive:error]", (e && e.message) || String(e),
                     "at", (e && e.filename) || "?", ":", (e && e.lineno) || "?");
        if (window.Sentry && window.Sentry.captureException && e && e.error) {
          window.Sentry.captureException(e.error);
        }
      } catch (_e) {}
    });
    window.addEventListener("unhandledrejection", function (e) {
      try {
        var reason = e && e.reason;
        console.warn("[solar-archive:unhandled-rejection]",
                     reason && (reason.message || String(reason)));
        if (window.Sentry && window.Sentry.captureException && reason) {
          window.Sentry.captureException(reason);
        }
      } catch (_e) {}
    });

    // Cookie banner wire-up. Shows on first visit when no consent
    // recorded. Idempotent — DOMContentLoaded re-entry is harmless.
    // Set once the banner has already waited out a handoff. Without it the
    // URL check below stays true forever, so when the overlay finally closed
    // the re-entry would defer again and the banner would never appear.
    var _cookieDeferredOnce = false;
    function _wireCookieBanner() {
      var banner = document.getElementById("cookieBanner");
      if (!banner) return;
      // No third-party telemetry configured (no GA4 measurement id, no Sentry
      // DSN) → there is nothing to consent to. Only strictly-necessary
      // localStorage is used, which needs no banner. Keep it hidden so the UI
      // matches the privacy policy. If a GA4 id / Sentry DSN is injected later,
      // the banner returns automatically.
      if (!_GA_MEASUREMENT_ID && !_SENTRY_DSN) {
        banner.classList.add("hidden");
        return;
      }
      // Framed (e.g. the legacy Shopify-homepage iframe embed): iframe
      // support was removed, the embed clips the page, and the banner's
      // buttons proved unreachable inside the frame (2026-08-10 cart QA).
      // Run strictly-necessary only: no analytics, no banner, and no
      // persisted choice so a later standalone visit still gets asked.
      var _framed = false;
      try { _framed = (window.self !== window.top); }
      catch (_e) { _framed = true; /* cross-origin throw = framed */ }
      if (_framed) {
        banner.classList.add("hidden");
        return;
      }
      if (_cookieConsentState()) {
        if (_cookieConsentState() === "accept") {
          _initGA4();
          try { _initSentry(); } catch (_e) {}
        }
        return;
      }
      // NOT while the handoff overlay is up.
      //
      // A visitor arriving from the experience lands straight into "Which look
      // do you want?", and the banner is bottom-fixed — so it materialised
      // directly over the Continue button at the exact moment of the decision
      // (audit in Chrome, 2026-08-26). Consent is not urgent and the purchase
      // is: defer to whenever the overlay closes, which is a beat where the
      // banner costs nothing. Everything stays strictly-necessary until then,
      // so nothing is consented-to by the delay.
      // The class is not set yet at wire-up time on a handoff arrival — the
      // overlay opens a moment later — so asking the DOM alone let the banner
      // through anyway. The URL says it deterministically and immediately: a
      // link from the film always carries the identity it is handing over.
      var _handoffIncoming = false;
      try {
        var _hq2 = new URLSearchParams(location.search);
        _handoffIncoming = !!(_hq2.get("d") && _hq2.get("wl"));
      } catch (_e) {}
      if (!_cookieDeferredOnce &&
          (_handoffIncoming || document.body.classList.contains("handoff-confirm"))) {
        _cookieDeferredOnce = true;
        var _seenOpen = document.body.classList.contains("handoff-confirm");
        var _defer = new MutationObserver(function () {
          var open = document.body.classList.contains("handoff-confirm");
          if (open) { _seenOpen = true; return; }
          // Only once the overlay has actually been open and then closed —
          // otherwise the first unrelated class change on <body> would let
          // the banner through while the handoff was still arriving.
          if (!_seenOpen) return;
          _defer.disconnect();
          _wireCookieBanner();
        });
        _defer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
        // Belt and braces: if the overlay never opens at all (a bare /store
        // link that happens to carry d= and wl=), consent must not be
        // suppressed forever.
        setTimeout(function () {
          if (_seenOpen) return;
          _defer.disconnect();
          _wireCookieBanner();
        }, 8000);
        return;
      }
      banner.classList.remove("hidden");
      var accept = document.getElementById("cookieBannerAccept");
      var decline = document.getElementById("cookieBannerDecline");
      function _stash(choice) {
        try { localStorage.setItem(_COOKIE_CONSENT_KEY, choice); } catch (_e) {}
        banner.classList.add("hidden");
        if (choice === "accept") {
          _initGA4();
          // Sentry init was also deferred until consent (reviewer M7).
          try { _initSentry(); } catch (_e) {}
        }
      }
      if (accept) accept.addEventListener("click", function () { _stash("accept"); });
      if (decline) decline.addEventListener("click", function () { _stash("decline"); });
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", _wireCookieBanner);
    } else {
      _wireCookieBanner();
    }

    // ── Config ───────────────────────────────────────────────────
    // Derive API base from current origin so the same page works in local dev,
    // staging, and production without CORS complexity.
    // When opened via file://, origin is "null" and fetch fails — allow ?api=URL override.
    var isFileProtocol = (window.location.protocol === "file:" || !window.location.origin || window.location.origin === "null");
    var API_BASE = (function() {
      var params = new URLSearchParams(window.location.search);
      if (params.has("api")) return params.get("api").replace(/\/+$/, "");
      if (isFileProtocol) return "";  // no backend when viewing from file without ?api=
      return window.location.origin;
    })();
    // ── Shareable deep links: phase 1 (early) ────────────────────
    // Read-only parse, stashed for the real hydration pass later (once
    // dateInput/wlGrid/_activateVibe etc. exist). The ONE thing that must
    // happen this early: state.selectedProduct, because
    // _normalizeStepWithState() (a few dozen lines down) demotes any
    // non-"product" step back to "product" whenever selectedProduct is
    // unset — which is exactly what silently threw away a shared #editor
    // link before hydration ever got a chance to run. Everything else
    // (date/time/wavelength/vibe) is inert until phase 2 actually acts on
    // it, so it's safe to just stash and move on.
    // ?fresh=1 — supported reset switch: wipe all persisted app state
    // BEFORE any restore path runs, so testers and support can force a
    // true first-visit experience. Clearing storage by hand is defeated
    // by the pagehide re-persist, which is why this exists.
    try {
      if (new URLSearchParams(window.location.search).get("fresh") === "1") {
        localStorage.clear();
        sessionStorage.clear();
      }
    } catch (_e) {}

    var _shareParams = (function () {
      try {
        var q = new URLSearchParams(window.location.search);
        // cat = a product CATEGORY to scroll to on handoff (from the 3D gallery,
        // e.g. mug->drink). Distinct from p (which commits a specific product).
        var rawCat = (q.get("cat") || "").toLowerCase();
        var validCat = PRODUCT_CATEGORY_ORDER.some(function (c) { return c.key === rawCat; })
          ? rawCat : "";
        return {
          p: q.get("p") || "",
          d: q.get("d") || "",
          t: q.get("t") || "",
          wl: q.get("wl") || "",
          vibe: q.get("vibe") || "",
          cat: validCat,
          // tune=1: the 3D gallery already settled date + wavelength, so land
          // on the fine-tune panel where the day's HEK events make the one
          // remaining question — which MOMENT of that day — answerable.
          tune: q.get("tune") === "1",
        };
      } catch (_e) {
        return { p: "", d: "", t: "", wl: "", vibe: "", cat: "", tune: false };
      }
    })();
    // A specific product (p) only wins when there's no category deep-link. A
    // handoff from the 3D gallery sends cat=<category> (browse that group), and
    // a stray p from a prior session's URL write-back must NOT pin a random,
    // contradictory product (e.g. cat=wall + p=shower_curtain).
    if (_shareParams.p && !_shareParams.cat) {
      var _sharedProduct = PRODUCTS.filter(function (p) { return p.id === _shareParams.p; })[0];
      if (_sharedProduct) state.selectedProduct = _sharedProduct.id;
    }

    var HEALTH_TIMEOUT_MS = 12000;    // 12s to allow cold start
    var FETCH_TIMEOUT_MS  = 90000;    // 90s for preview gen (NASA fetch can be slow)
    var WAKE_RETRY_DELAY  = 5000;     // 5s between retries when waking
    // MH-12 waking panel. A render request that has waited this long while
    // /api/health is still unanswered shows the panel; a warm origin answers
    // first and the panel never appears. Declared up here because the
    // handoff can start a render before the health section below has run.
    var WAKING_PANEL_DELAY_MS = 1000;
    var WAKING_STILL_MS = 20000;      // after this the copy says "still working"
    var _wakingWaits = 0;             // render requests in flight
    var _wakingRetrying = 0;          // requests waiting for their one retry
    var _onlineWaiters = [];          // resolved by the next health verdict
    var _healthChainActive = false;   // a checkBackendHealth chain is running
    var _wakingStillTimer = null;
    var HQ_POLL_DEADLINE_MS = 5 * 60000; // hard cap on any render poll loop
    // Poll backoff. Both render loops used a flat 1.5 s, so a 90 s wait cost
    // ~170 requests (a tester counted them) — and generate_preview is a POST
    // that re-submits the whole job description each tick, not a cheap status
    // read. Start responsive, then ease off: most renders finish early, and a
    // 4-minute render now costs ~30 requests instead of ~160.
    function _pollDelay(attempt) {
      return Math.min(1500 * Math.pow(1.35, Math.max(0, attempt)), 8000);
    }
    var IMG_LOAD_TIMEOUT_MS = 60000;  // an <img> that never fires load/error

    // ── Attribution citation strings ─────────────────────────────
    // Referenced when we wire the per-product attribution work
    // (Patricia's P1 follow-up). Kept here so the strings live
    // next to the code that consumes them, not buried in a doc.
    //
    //   SDO_ACK   — NASA SDO rules-of-the-road acknowledgement;
    //               required on any SDO-derived imagery regardless
    //               of source format.
    //   AIA_PAPER — Lemen 2012 AIA instrument paper. Cite when
    //               the product describes the AIA instrument.
    //   RHEF_PAPER — Gilly & Cranmer 2025, Sol. Phys. 300:174 — the
    //                radial histogram equalization filter method
    //                paper. Cite on the RHEF / HQ RHEF tier
    //                descriptions.
    //   HELIOVIEWER_ACK — Required only when Helioviewer service
    //                     was used to produce the rendered image
    //                     (i.e. JPG tier from takeScreenshot).
    //                     NOT required on FITS-derived prints
    //                     (Raw / RHEF / HQ RHEF) since those go
    //                     through VSO → SunPy bypassing Helioviewer.
    var CITATIONS = {
      // NEEDS-FIX (workflow wx5fi2brl, sdo-rules-of-the-road) settled
      // this at the full NASA canonical phrasing — the SDO Rules of the
      // Road credit the relevant instrument SCIENCE TEAMS, not just
      // "the AIA science team". Keep in sync with index.html's
      // .hero-credit line (both currently use this full form).
      SDO_ACK: "Courtesy of NASA/SDO and the AIA, EVE, and HMI science teams.",
      AIA_PAPER: "Lemen, J. R., et al. 2012, Sol. Phys., 275, 17.",
      RHEF_PAPER: "Gilly & Cranmer 2025, Sol. Phys. 300, 174 (https://ui.adsabs.harvard.edu/abs/2025SoPh..300..174G).",
      HELIOVIEWER_ACK: "This work has made use of the Helioviewer Project, an open-source project for visualisation of solar and heliospheric data."
    };

    // ── Back-button: unwind app state instead of leaving the page ──
    // The app pushes a history state when significant transitions
    // happen (currently: opening the editor in commitProductSelection).
    // Pressing the browser back button fires popstate, and we reverse
    // the transition — close the editor, scroll back to the product
    // picker. After all in-app states are unwound, the next back
    // press exits the page (or the Shopify iframe page) normally.
    // The handler is registered lazily inside DOMContentLoaded so
    // editSection / productSection lookups succeed.
    // KNOWN-LIMITATION / REPRO (Tom QA round-2, deferred state-machine
    // item — documented here so it's reproducible end-to-end):
    //   1. Pick product A → open editor → in the variant picker choose
    //      a NON-default variant (e.g. the large size), generate a real
    //      mockup so state.uploadedPrintifyId* + state.mockups[A] fill.
    //   2. Press the browser Back button. This handler hides the editor
    //      and scrolls to the product picker, but intentionally does NOT
    //      clear state.selectedVariantByProduct[A] or the cached mockup/
    //      upload ids — so the picked variant survives (desired) BUT the
    //      mockup cached against it is now detached from the closed
    //      editor session.
    //   3. Re-open product A's editor. It shows the prior variant +
    //      stale mockup without re-verifying that the variant/upload
    //      still match the current edit state.
    // The correct fix is a proper editor-session state machine (reset
    // or re-verify uploadedPrintifyId*/mockups on re-entry), tracked as
    // a deferred item in TODOS.md. This comment exists so the repro
    // isn't lost; the handler below only owns the navigation unwind.
    window.addEventListener("popstate", function(e) {
      // Step-machine path (added with the product-first workflow
      // inversion — see /Users/gilly/.claude/plans/quirky-munching-orbit.md).
      // If the popped history entry carries a step, drive the machine.
      if (e && e.state && typeof e.state.step === "string") {
        _applyStep(e.state.step, { fromPopstate: true });
        return;
      }
      // No step in the history state. Derive intent from the hash so
      // mashing the back button always lands us on the right step
      // instead of leaving the body class stale. Empty hash = image
      // (the first step since the 2026-08-09 date→image→product→size
      // reorder); #product / #editor explicit; bogus hash = image.
      var hashStep = (location.hash || "").replace(/^#/, "").trim();
      if (!_isValidStep(hashStep)) hashStep = "image";
      _applyStep(hashStep, { fromPopstate: true });
    });

    // ── Workflow step machine ────────────────────────────────────
    // Four-step navigation primitive: "product" | "image" | "editor"
    // | "review". Sources of truth:
    //   state.currentStep — the canonical value
    //   document.body.classList.step-{name} — drives CSS section
    //     visibility (one class at a time)
    //   location.hash — serializes the step so the browser back button
    //     and bookmarkable links work (hash "" = product, "#image",
    //     "#editor", "#review")
    //
    // setStep(name) is the public mutator. It calls _applyStep (which
    // does the side-effect work without touching history) and then
    // pushes a history entry so the browser back button can rewind.
    // popstate listens for entries with state.step and calls _applyStep
    // with {fromPopstate:true} so we don't re-push history during
    // a back-button traversal.
    //
    // popStep() goes back one step in the workflow. It's the breadcrumb
    // pill click handler.
    //
    // Commit 1 (this file): plumbing only. Default state.currentStep =
    // "image" preserves today's behaviour. CSS section-hiding rules
    // arrive in commit 3 (cold-default to "product").
    // 2026-08-09 funnel reorder (audit §6.6, Gilly's call): the image —
    // the emotional core of the product — comes FIRST, then the object
    // it goes on. date/image → product → editor(+size via modal).
    var _STEP_ORDER = ["image", "product", "editor", "review"];
    function _isValidStep(s) { return _STEP_ORDER.indexOf(s) >= 0; }
    // Keeps the floating master-tier toggle (#vibeRevealCta) pinned BELOW
    // the workflow breadcrumb on step "image" (the only step where both are
    // visible at once) and back at the top otherwise. The toggle's position
    // is set as an inline !important style (see bootstrap below) so it can
    // never fall out of position — but that same inline !important also
    // permanently wins over the step-aware CSS rule for `top`, so this must
    // be the one place computing that value; a step-image top pin left over
    // from a previous step drops the toggle right on top of the breadcrumb.

    function _applyStep(name, opts) {
      opts = opts || {};
      if (!_isValidStep(name)) return;
      var prev = state.currentStep;
      state.currentStep = name;
      // Body class — strip any prior step-{name} + add the new one.
      var body = document.body;
      if (body) {
        _STEP_ORDER.forEach(function (s) {
          body.classList.remove("step-" + s);
        });
        body.classList.add("step-" + name);
        // Editor-only body classes leak into the product / image step
        // when the user navigates back. Force-clear here so the step
        // machine owns the lifecycle (STRESS-011).
        if (name !== "editor") {
          body.classList.remove("single-preview-mode");
        }
      }
      // STRESS-009: scroll-position reset on step transitions. Before
      // this, clicking "Pick a variant" while scrolled mid-page left
      // the user stranded at the previous scrollY relative to the now-
      // hidden product grid (or near the bottom of the new step's
      // content if the doc shrank). Always scroll to top of the
      // newly-visible step's content so the user starts where the
      // step's primary affordance is. Skip on popstate (the browser
      // restores its own scroll position) and on initial bootstrap
      // (no transition yet).
      if (!opts.fromPopstate && prev && prev !== name) {
        // Explicit scroll target per destination step. The previous
        // implementation (single unconditional scrollTo(0,0) followed
        // by a smooth scrollIntoView elsewhere) was unreliable — both
        // because of double-scroll fights and because of "scroll target
        // is hidden under the new step's body-class CSS." Now we wait
        // one paint for the body-class swap, then jump to the top of
        // the newly-revealed section.
        var _scrollName = name;
        // setTimeout, not rAF — the same house rule already documented at the
        // wavelength-config scroll below ("rAF freezes on hidden tabs, house
        // rule since PR #48"). This call site predates that rule and still used
        // rAF, which means the post-transition scroll silently never ran in a
        // backgrounded or hidden tab: the step changed, the page stayed put.
        // One tick is all that was ever needed to let the body-class swap
        // repaint before measuring.
        setTimeout(function () {
          try {
            var target = null;
            if (_scrollName === "product") {
              target = document.getElementById("productSection");
            } else if (_scrollName === "image") {
              target = document.querySelector(".vibe-grid-section")
                    || document.getElementById("configSection");
            } else if (_scrollName === "editor") {
              target = document.getElementById("imageStage")
                    || document.querySelector(".editor-with-preview")
                    || document.getElementById("editSection");
            }
            if (target && typeof target.getBoundingClientRect === "function") {
              // Account for the fixed top bars: breadcrumb (~44px) +
              // master toggle (~40px) ≈ 100px on step image. Editor
              // hides both, so 0 there. Product hides them too.
              var topPad = _scrollName === "image" ? 100 : 0;
              // `immediate` because this is a step CUT, not a journey: the
              // visitor asked to be somewhere else, and animating the travel
              // would make every step change feel slower than it is.
              if (!scrollToTarget(target, { offset: -topPad, immediate: true })) {
                var rect = target.getBoundingClientRect();
                var dest = (window.scrollY || 0) + rect.top - topPad;
                window.scrollTo({ top: Math.max(0, dest), behavior: "auto" });
              }
            } else if (!scrollToTarget(0, { immediate: true })) {
              window.scrollTo({ top: 0, behavior: "auto" });
            }
          } catch (_e) {
            try { window.scrollTo(0, 0); } catch (_e2) {}
          }
          // The body-class swap above changed which sections are displayed,
          // which invalidates every measured ScrollTrigger start/end on the
          // page. Without this, trigger points silently go stale the first
          // time anyone advances a step.
          refreshTriggers();
        });
      }
      // Hash sync — skip when coming from popstate (the browser
      // already updated location.hash before firing the event).
      if (!opts.fromPopstate) {
        var targetHash = (name === "image") ? "" : ("#" + name);
        if (location.hash !== targetHash) {
          // Use replaceState here when pushHistory is false (e.g.
          // initial sync) to avoid an extra back-stack entry.
          if (opts.pushHistory) {
            try { history.pushState({ step: name }, "", targetHash || location.pathname + location.search); }
            catch (_e) {}
          } else {
            try { history.replaceState({ step: name }, "", targetHash || location.pathname + location.search); }
            catch (_e) {}
          }
        }
      }
      // Fire a custom event so other modules (mockup-display logic,
      // editor lifecycle, etc.) can react without poking state directly.
      try {
        body.dispatchEvent(new CustomEvent("solar-archive:step-change",
          { detail: { from: prev, to: name } }));
      } catch (_e) {}
    }
    function setStep(name) { _applyStep(name, { pushHistory: true }); }
    function popStep() {
      // Go back one step in the workflow order (not necessarily one
      // history entry). For breadcrumb-pill clicks.
      var idx = _STEP_ORDER.indexOf(state.currentStep);
      if (idx <= 0) return;
      setStep(_STEP_ORDER[idx - 1]);
    }
    // Bootstrap: read hash on cold load. Commit 3 of the workflow
    // refactor flips the cold default to "product" so the photoreal
    // Printify mockups are the landing surface. Honour the hash so
    // bookmarks / deep links to #image or #editor restore the right
    // step — but downgrade to "product" if the required state isn't
    // there (a deep-link to #editor without a picked product would
    // strand the user on a black canvas).
    var _initialStep = "image";
    var _hashStep = (location.hash || "").replace(/^#/, "").trim();
    if (_isValidStep(_hashStep)) _initialStep = _hashStep;
    state.currentStep = state.currentStep || _initialStep;
    // STRESS-003: extract the cold-init "is the requested step
    // actually reachable" guard into a reusable helper so we can call
    // it on BFCache restore (pageshow) too. Without that, a user who
    // navigated away and back from a deep-link like #image landed on
    // the wrong step.
    function _normalizeStepWithState() {
      // Demote when the requested step needs state that isn't there:
      // editor/review need a product AND an image; product needs
      // nothing (it's a browsable grid). Land the user at the first
      // step whose prerequisites are actually met.
      if (state.currentStep === "editor" || state.currentStep === "review") {
        var demote = null;
        if (!state.selectedProduct && !state.originalImage) demote = "image";
        else if (!state.selectedProduct) demote = "product";
        else if (!state.originalImage) demote = "image";
        if (demote) {
          state.currentStep = demote;
          try { history.replaceState({ step: demote }, "", location.pathname + location.search); }
          catch (_e) {}
        }
      }
      // STRESS-014: re-clear any bogus #-hash. The earlier check ran
      // BEFORE _applyStep wrote its own replaceState, so a bogus hash
      // could race back in. Re-do the check post-bootstrap so the
      // address bar always ends clean.
      if (location.hash && !_isValidStep((location.hash || "").replace(/^#/, ""))) {
        try { history.replaceState({ step: state.currentStep }, "", location.pathname + location.search); }
        catch (_e) {}
      }
    }
    _normalizeStepWithState();
    _applyStep(state.currentStep);
    _normalizeStepWithState();
    // Hoist the floating master-tier toggle out of <main> and into
    // <body> at INIT — not gated on _loadVibeManifest because (a) the
    // manifest only resolves successfully when warm tiers exist and
    // (b) on a cold reload at step "image" the toggle was rendering
    // inside <main>, and any later ancestor transform (the .section
    // fadeInUp animation leaves transform: translateY(0) applied) was
    // promoting <main> to a containing block for position:fixed, so
    // the toggle scrolled with the page instead of pinning. Re-parent
    // unconditionally so position:fixed always anchors to the viewport.
    // Idempotent — _loadVibeManifest does the same call later and
    // appendChild on an already-direct-body child is a no-op.
    try {
      // NOTE: #vibeRevealCta is NO LONGER hoisted or pinned. It now lives
      // inline under the section-1 headline, next to the cards it actually
      // modifies. It was floated to the top of the viewport so it stayed
      // reachable while scrolling the picker, but that made a comparison
      // control the most prominent thing on the page and put it above the
      // step it belongs to. The pinning code (re-parent to <body> plus inline
      // !important position/top/left/transform) is deliberately gone rather
      // than disabled, so nothing re-pins it by accident.
      var _bcInit = document.getElementById("workflowBreadcrumb");
      if (_bcInit) {
        if (_bcInit.parentElement !== document.body) {
          document.body.appendChild(_bcInit);
        }
        _bcInit.style.setProperty("position", "fixed", "important");
        // + the holiday banner's on-screen height (see the banner offset block)
        _bcInit.style.setProperty("top", "calc(max(8px, env(safe-area-inset-top, 0px)) + var(--holiday-banner-offset, 0px))", "important");
        _bcInit.style.setProperty("left", "50%", "important");
        _bcInit.style.setProperty("transform", "translateX(-50%)", "important");
        _bcInit.style.setProperty("z-index", "52", "important");
      }
    } catch (_e) {}
    // BFCache restore (Safari back/forward optimisation): the page is
    // restored from memory without re-firing DOMContentLoaded, so the
    // bootstrap normalisation never re-runs. pageshow fires with
    // event.persisted=true on those restores; re-normalise so deep-
    // link restorations don't strand on the wrong step.
    window.addEventListener("pageshow", function (e) {
      if (e && e.persisted) {
        _normalizeStepWithState();
        _applyStep(state.currentStep);
      }
    });
    // Expose for the breadcrumb component (commit 2) and debugging.
    try {
      window.SolarArchive = window.SolarArchive || {};
      window.SolarArchive.setStep = setStep;
      window.SolarArchive.popStep = popStep;
    } catch (_e) {}

    // ── Hero front doors (MH-13) ────────────────────────────────
    // Plain links in the hero (zero-JS: anchors to #yourDay and
    // #productSection). With JS each door switches the step machine to its
    // step; the date door then focuses the date field, which is never
    // filled or submitted on the visitor's behalf. A GA4 event names the
    // door, only after cookie consent (gtag exists only after accept).
    (function initHeroDoors() {
      document.querySelectorAll(".hero-door[data-door]").forEach(function (door) {
        door.addEventListener("click", function (e) {
          var which = door.getAttribute("data-door");
          if (window.gtag && _cookieConsentState() === "accept") {
            try { window.gtag("event", "hero_door_chosen", { door: which }); } catch (_e) {}
          }
          if (which === "product") {
            e.preventDefault();
            if (state.currentStep !== "product") setStep("product");
            else _scrollToEl(document.getElementById("productSection"), "start");
          } else if (which === "date") {
            e.preventDefault();
            if (state.currentStep !== "image") setStep("image");
            setTimeout(function () {
              var card = document.getElementById("yourDay");
              _scrollToEl(card, "center");
              var input = document.getElementById("vibeBirthdayInput");
              try { if (input) input.focus({ preventScroll: true }); } catch (_e) {}
            }, 60);
          }
        });
      });
    })();

    // ── Workflow breadcrumb renderer ────────────────────────────
    // Populates #workflowBreadcrumb with back-pills based on the
    // current step + what's been locked in (state.selectedProduct,
    // state.activeVibeSlug). Called whenever those state fields
    // change (commitProductChoice, _activateVibe, setStep transitions).
    // Each pill is a <button> that calls setStep(targetStep) so the
    // browser-back history stays consistent.
    //
    // Shape per step:
    //   product:  hidden — no completed steps to show
    //   image:    [← Product · Variant]
    //   editor:   [← Product · Variant] [← Image · Wavelength]
    //   review:   [← Product · Variant] [← Image · Wavelength] [← Editor]
    //
    // The master toggle (#vibeRevealCta) keeps its own position; the
    // breadcrumb sits visually beside it. On step "editor" both the
    // breadcrumb and the master toggle hide (editor owns the screen).
    // Persistent across steps image/product/editor/review (2026-08-17,
    // Gilly: "keep that vibe" — liked the centered pills enough to want
    // them always on, not just on step "image"). Completes the shape this
    // was always documented for but never fully wired:
    //   product: [← Sun]
    //   image:   [← Product · Variant]
    //   editor:  [← Product · Variant] [← Sun]
    //   review:  [← Product · Variant] [← Sun] [← Editor]
    // Each pill only ever points at a step OTHER than the current one —
    // "you are here" isn't a link. The Sun pill routes through
    // _editHandoffSun (not a bare setStep) so it opens the same wl/time/look
    // picker the summary chip's pencil does, not just a bare step jump.
    function _renderBreadcrumb() {
      var container = document.getElementById("workflowBreadcrumb");
      var pillBox = document.getElementById("workflowBreadcrumbPills");
      if (!container || !pillBox) return;
      var step = state.currentStep;
      var pills = [];
      if (state.selectedProduct && step !== "product") {
        var prod = _currentSelectedProductObj();
        var name = (prod && prod.name) || state.selectedProduct;
        // Do NOT include a raw variant ID suffix — friction agent
        // reported "← Unisex T-Shirt · #18076" leaked Printify's
        // internal id into the user-facing breadcrumb. The variant
        // colour + size is visible inside the variant modal; the pill
        // just identifies the product.
        pills.push({
          label: name,
          target: "product",
          aria: "Change product",
        });
      }
      if (state.originalImage && step !== "image") {
        pills.push({
          label: state.wavelength ? (state.wavelength + " Å") : "Sun",
          target: "image",
          aria: "Change wavelength, time, or look",
        });
      }
      if (step === "review" && state.originalImage) {
        pills.push({ label: "Editor", target: "editor", aria: "Back to the editor" });
      }
      // Forward path: with a product AND an image in hand, the editor
      // is one click away. Matters most while holdImageStep is set
      // (auto-advance suppressed), but it's an honest affordance
      // wherever it's still ahead of you.
      if (state.selectedProduct && state.originalImage && (step === "image" || step === "product")) {
        pills.push({
          label: "Continue to editor",
          target: "editor",
          aria: "Continue to the editor",
          forward: true,
        });
      }
      var html = pills.map(function (p) {
        return '<button type="button" class="workflow-breadcrumb-pill" ' +
               'data-target-step="' + p.target + '" ' +
               'aria-label="' + p.aria + '">' +
               (p.forward ? '' : '<span class="arrow" aria-hidden="true">←</span> ') +
               escapeHtmlSimple(p.label) +
               (p.forward ? ' <span class="arrow" aria-hidden="true">→</span>' : '') +
               '</button>';
      }).join('<span class="workflow-breadcrumb-sep" aria-hidden="true">›</span>');
      pillBox.innerHTML = html;
      container.classList.toggle("hidden", !pills.length);
      // Wire click — delegate so re-renders don't accumulate listeners.
      // We rebind here because innerHTML wipe discarded any prior wiring.
      pillBox.onclick = function (e) {
        var btn = e.target.closest(".workflow-breadcrumb-pill");
        if (!btn) return;
        var target = btn.getAttribute("data-target-step");
        if (target === "editor") state.holdImageStep = false;
        if (target === "image") {
          if (typeof _editHandoffSun === "function") _editHandoffSun();
          return;
        }
        if (target) setStep(target);
      };
    }
    // Re-render whenever the step changes.
    document.body.addEventListener("solar-archive:step-change", _renderBreadcrumb);
    try { window.SolarArchive._renderBreadcrumb = _renderBreadcrumb; } catch (_e) {}

    // ── Iframe-embed removed ─────────────────────────────────────
    // Solar Archive was previously served as an iframe inside the
    // Shopify storefront, which forced a pile of fragile workarounds:
    // postMessage scroll-tracking, height-resync, FAB anchoring, a
    // floating canvas implementation, and centred-overlay tracking
    // for modals. That code lived here through commit b74ba45.
    //
    // Strategy: Shopify is now used purely as a checkout backend.
    // The full creation experience lives at solar-archive.onrender.com
    // (and gilly.space/shop, via Hover URL forward). No iframe → all
    // sticky / fixed / scroll behaviour works natively without the
    // scaffolding that used to live here.
    //
    // Stubs below are kept as no-ops so call sites that still mention
    // _registerCenteredOverlay / _unregisterCenteredOverlay don't have
    // to be hand-touched in this commit. They run unconditionally and
    // do nothing.
    function _registerCenteredOverlay(_overlay) { /* no-op */ }
    function _unregisterCenteredOverlay(_overlay) { /* no-op */ }

    // ── Auto-scroll ─────────────────────────────────────────────
    // Now that we're not iframe-embedded, native scrollIntoView is
    // the right tool everywhere. The embedded-mode parent-postMessage
    // dance was deleted alongside the rest of the iframe scaffolding.
    // Single funnel for every DOCUMENT scroll in the app. Once Lenis owns the
    // scroll, a native scrollIntoView is a second animator competing for the
    // same scrollTop, which shows up as stutter and overshoot rather than a
    // clean move — so everything routes through here and motion.js decides.
    // Falls back to native automatically when Lenis is absent (static tier,
    // reduced motion, or vendor failed to load).
    //
    // Scrolls of INTERNAL containers (e.g. the variant list, which has its own
    // overflow-y) must NOT come through here: Lenis only owns the document.
    // `immediate` preserves the several call sites that deliberately used
    // behavior:"auto" so the scroll lands SYNCHRONOUSLY, before downstream
    // layout mutations (HEK un-hide, product grid reveal) can cancel a smooth
    // scroll mid-flight. Dropping that would reintroduce a fixed bug.
    function _scrollToEl(el, block, immediate) {
      if (!el) return;
      block = block || "start";
      // "center"/"nearest" have no Lenis equivalent, so approximate by offset.
      var offset = 0;
      try {
        if (block === "center") {
          offset = -Math.max(0, (window.innerHeight - el.getBoundingClientRect().height) / 2);
        }
      } catch (_e0) { offset = 0; }
      if (scrollToTarget(el, { offset: offset, immediate: !!immediate })) return;
      try { el.scrollIntoView({ behavior: immediate ? "auto" : "smooth", block: block }); }
      catch (_e2) { try { el.scrollIntoView(); } catch (_e3) {} }
    }

    // ── User-resizable editor canvas (proportional + centered) ──────
    // A corner grip lets the user scale the editor canvas to fit their
    // device — the floating embed canvas can otherwise dominate a short
    // viewport. Drives --editor-scale on .image-stage (CSS scales width
    // + height caps; margin:auto keeps it centered). Persisted per
    // device in localStorage; double-click resets. Pointer events cover
    // mouse + touch; the handle stops propagation so it never starts a
    // canvas pan/crop.
    var _EDITOR_SCALE_KEY = "sa_editor_scale";
    // Min editor scale: how small the canvas can shrink. Lowered from
    // 0.4 → 0.2 so users can collapse the canvas to a thumbnail and free
    // screen real estate for the sliders/controls (esp. in the embed
    // where the canvas floats over a short viewport).
    var _EDITOR_SCALE_MIN = 0.2;
    function _curEditorScale(stage) {
      var s = parseFloat(getComputedStyle(stage).getPropertyValue("--editor-scale"));
      return (s > 0 && s <= 1) ? s : 1;
    }
    function _resyncFloatAfterResize() {
      // No-op now that the iframe floating-canvas implementation is
      // gone. Kept as a stub so any straggler caller doesn't throw.
    }
    function setupEditorResize() {
      var stage = document.getElementById("imageStage");
      if (!stage || stage.querySelector(".editor-resize-handle")) return;
      // Restore saved scale.
      try {
        var saved = parseFloat(localStorage.getItem(_EDITOR_SCALE_KEY));
        if (saved >= _EDITOR_SCALE_MIN && saved <= 1) {
          stage.style.setProperty("--editor-scale", saved.toFixed(3));
        }
      } catch (_e) { /* localStorage blocked — fine, defaults to 1 */ }

      var handle = document.createElement("div");
      handle.className = "editor-resize-handle";
      handle.setAttribute("role", "slider");
      handle.setAttribute("tabindex", "0");
      handle.setAttribute("aria-label",
        "Resize editor. Drag to scale; arrow keys adjust; double-click to reset.");
      handle.setAttribute("aria-valuemin", String(Math.round(_EDITOR_SCALE_MIN * 100)));
      handle.setAttribute("aria-valuemax", "100");
      handle.setAttribute("aria-valuenow", String(Math.round(_curEditorScale(stage) * 100)));
      stage.appendChild(handle);

      var dragging = false, startX = 0, startY = 0, startW = 0, fullW = 0;
      function applyScale(scale) {
        scale = Math.max(_EDITOR_SCALE_MIN, Math.min(1, scale));
        stage.style.setProperty("--editor-scale", scale.toFixed(3));
        handle.setAttribute("aria-valuenow", String(Math.round(scale * 100)));
        return scale;
      }
      function persist(scale) {
        try {
          if (scale >= 0.995) localStorage.removeItem(_EDITOR_SCALE_KEY);
          else localStorage.setItem(_EDITOR_SCALE_KEY, scale.toFixed(3));
        } catch (_e) { /* ignore */ }
      }
      handle.addEventListener("pointerdown", function (e) {
        e.preventDefault();
        e.stopPropagation();
        dragging = true;
        try { handle.setPointerCapture(e.pointerId); } catch (_e) {}
        startX = e.clientX; startY = e.clientY;
        // 100% reference = the stage's containing block (the grid cell /
        // positioned editor), measured from the parent's width.
        var parent = stage.parentElement;
        fullW = (parent ? parent.getBoundingClientRect().width : stage.getBoundingClientRect().width) || 1;
        startW = stage.getBoundingClientRect().width;
      });
      handle.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        // Diagonal drag: average the two axes so the corner feels
        // natural (out = bigger, in = smaller).
        var delta = ((e.clientX - startX) + (e.clientY - startY)) / 2;
        applyScale((startW + delta) / fullW);
      });
      function endDrag(e) {
        if (!dragging) return;
        dragging = false;
        try { handle.releasePointerCapture(e.pointerId); } catch (_e) {}
        persist(_curEditorScale(stage));
      }
      handle.addEventListener("pointerup", endDrag);
      handle.addEventListener("pointercancel", endDrag);
      handle.addEventListener("dblclick", function (e) {
        e.preventDefault();
        e.stopPropagation();
        applyScale(1);
        persist(1);
      });
      // Keyboard: arrows nudge ±5%, Home/End jump to min/full.
      handle.addEventListener("keydown", function (e) {
        var cur = _curEditorScale(stage), next = cur;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = cur - 0.05;
        else if (e.key === "ArrowRight" || e.key === "ArrowUp") next = cur + 0.05;
        else if (e.key === "Home") next = _EDITOR_SCALE_MIN;
        else if (e.key === "End") next = 1;
        else return;
        e.preventDefault();
        persist(applyScale(next));
      });
    }
    setupEditorResize();

    // ── Mobile-only: drag-to-resize the sticky preview pane ──────
    // F16 (audit 2026-05-22, round 3): with image-stage hidden on
    // mobile, the mockup preview is now THE canvas. CSS pins it
    // sticky at top:0; this handle lets the user scale the canvas
    // down to free up viewport for sliders (or back up to inspect
    // detail) without scrolling away from the live preview.
    // Mirrors setupEditorResize() above but targets
    // .selected-product-preview and drives --preview-scale.
    function setupMobilePreviewResize() {
      if (!window.matchMedia || !window.matchMedia("(max-width: 749px)").matches) return;
      var pane = document.getElementById("selectedProductPreview");
      if (!pane || pane.querySelector(".preview-resize-handle")) return;
      var KEY = "sa_preview_scale";
      var MIN = 0.4, MAX = 1.2;
      // Restore saved scale (per device).
      try {
        var saved = parseFloat(localStorage.getItem(KEY));
        if (saved >= MIN && saved <= MAX) {
          pane.style.setProperty("--preview-scale", saved.toFixed(3));
        }
      } catch (_e) { /* localStorage blocked — defaults to 1 */ }

      var handle = document.createElement("div");
      handle.className = "preview-resize-handle";
      handle.setAttribute("role", "slider");
      handle.setAttribute("tabindex", "0");
      handle.setAttribute("aria-label",
        "Resize preview. Drag to scale; arrow keys adjust; double-click to reset.");
      handle.setAttribute("aria-valuemin", String(Math.round(MIN * 100)));
      handle.setAttribute("aria-valuemax", String(Math.round(MAX * 100)));
      pane.appendChild(handle);

      function curScale() {
        var s = parseFloat(getComputedStyle(pane).getPropertyValue("--preview-scale"));
        return (s >= MIN && s <= MAX) ? s : 1;
      }
      function applyScale(s) {
        s = Math.max(MIN, Math.min(MAX, s));
        pane.style.setProperty("--preview-scale", s.toFixed(3));
        handle.setAttribute("aria-valuenow", String(Math.round(s * 100)));
        return s;
      }
      function persist(s) {
        try {
          if (Math.abs(s - 1) < 0.005) localStorage.removeItem(KEY);
          else localStorage.setItem(KEY, s.toFixed(3));
        } catch (_e) {}
      }
      // Seed aria-valuenow.
      handle.setAttribute("aria-valuenow", String(Math.round(curScale() * 100)));

      var dragging = false, startX = 0, startY = 0, startScale = 1;
      handle.addEventListener("pointerdown", function (e) {
        e.preventDefault();
        e.stopPropagation();
        dragging = true;
        handle.classList.add("dragging");
        try { handle.setPointerCapture(e.pointerId); } catch (_e) {}
        startX = e.clientX; startY = e.clientY;
        startScale = curScale();
      });
      handle.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        // Average X+Y so the corner feels natural: out (right/down) = bigger.
        // 1.0 of scale ≈ 200 px of diagonal drag (felt right on a 390-px viewport).
        var delta = ((e.clientX - startX) + (e.clientY - startY)) / 2;
        applyScale(startScale + delta / 200);
      });
      function endDrag(e) {
        if (!dragging) return;
        dragging = false;
        handle.classList.remove("dragging");
        try { handle.releasePointerCapture(e.pointerId); } catch (_e) {}
        persist(curScale());
      }
      handle.addEventListener("pointerup", endDrag);
      handle.addEventListener("pointercancel", endDrag);
      handle.addEventListener("dblclick", function (e) {
        e.preventDefault(); e.stopPropagation();
        persist(applyScale(1));
      });
      handle.addEventListener("keydown", function (e) {
        var cur = curScale(), next = cur;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = cur - 0.05;
        else if (e.key === "ArrowRight" || e.key === "ArrowUp") next = cur + 0.05;
        else if (e.key === "Home") next = MIN;
        else if (e.key === "End") next = MAX;
        else return;
        e.preventDefault();
        persist(applyScale(next));
      });
    }
    setupMobilePreviewResize();

    // ── Dark mode detection ──────────────────────────────────────
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      document.documentElement.classList.add("dark");
    }
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function(event) {
      if (event.matches) {
        document.documentElement.classList.add("dark");
      } else {
        document.documentElement.classList.remove("dark");
      }
    });

    // ── MOLTEN RECORD motion engine ──────────────────────────────
    // Fire-and-forget. Everything inside is optional enhancement over a store
    // that already works, so a rejection here must never surface as a broken
    // page — it just means the visitor keeps the CSS-only experience.
    // Deferred to idle so the ~100KB vendor bundle never competes with the
    // product grid, mockups, or the backend warm-up for bandwidth.
    // Micro-interactions run IMMEDIATELY and independently of the motion
    // engine: they are pure CSS transitions driven by pointer handlers, with
    // no GSAP and no rAF, so hover feedback is instant and survives the tween
    // engine failing to load at all.
    try { initInteractions(); } catch (_eInter) {}

    (function () {
      var go = function () { initMotion().catch(function () {}); };
      if (typeof window.requestIdleCallback === "function") {
        // Always pass a timeout: without one, requestIdleCallback can go
        // unfired indefinitely on a page that stays busy, and this page is
        // busy for a while on a cold load.
        window.requestIdleCallback(go, { timeout: 2500 });
      } else {
        setTimeout(go, 600);
      }
    })();

    // ── State + Phase B manifest ─────────────────────────────────
    // The state singleton and the default-mockup manifest now live in
    // ./state.js. Imported at the top of this file. Reads through the
    // `state` and `defaultMockupManifest` identifiers behave exactly
    // like the previous closure-captured vars; the manifest reassign
    // goes through setDefaultMockupManifest() because `let` bindings
    // are read-only from outside their declaring module.

    // ── Product catalog (Printify blueprint/provider/variant model) ──
    // The PRODUCTS array lives in ./products.js and is imported at the
    // top of this file. previewView (per-product framing for the gallery
    // mockup) is still local — it'll migrate with the mockup module in
    // step 4. See products.js for the catalog rationale + how aspect
    // ratios map to Printify print panels.

    // ── Session catalog (user-requested products) ────────────────
    // Products the user submits via the "Request a product" tab are added
    // here for the current session so they can preview/edit/checkout them
    // without waiting for admin approval. Persisted to sessionStorage so
    // a tab refresh keeps them; they clear on tab close. When an admin
    // approves a submission, the approved_catalog.json entry takes over
    // and dedup logic hides the session entry on next load.
    var SESSION_CATALOG_KEY = "solarArchive.sessionCatalog.v1";
    function loadSessionCatalog() {
      try {
        var raw = sessionStorage.getItem(SESSION_CATALOG_KEY);
        if (!raw) return [];
        var arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr : [];
      } catch (_e) { return []; }
    }
    function saveSessionCatalog(arr) {
      try {
        sessionStorage.setItem(SESSION_CATALOG_KEY, JSON.stringify(arr || []));
      } catch (_e) { /* quota — best effort */ }
    }
    // Build a product-catalog entry from a feedback submission's product_request
    // payload plus the Printify variant details we already fetched to populate
    // the feedback UI.
    function makeProductFromRequest(req, opts) {
      if (!req || !req.blueprintId) return null;
      var id = "user_" + req.blueprintId + "_" + (req.printProviderId || "any");
      var title = req.title || ("Blueprint " + req.blueprintId);
      var ar = (opts && opts.aspectRatio) || { w: 1, h: 1 };
      // Opinionated default so the card renders — admin sets final pricing when approving.
      var price = (opts && opts.price) || "Custom — pricing TBD";
      var checkoutPrice = (opts && opts.checkoutPrice) || 2499;
      // Print-area shape: passed in from the request modal (or carried
      // on the request payload if it's already there). "circle" makes
      // the editor clip the image to a disc and centres the vignette
      // on the inscribed circle, matching how products like the round
      // pet-leash button or wall clock face actually print.
      var printShape =
        (opts && opts.printShape) ||
        (req && req.printShape) ||
        "rectangle";
      return {
        id: id,
        name: title,
        desc: req.variantTitle ? ("Variant: " + req.variantTitle) : "User-requested product",
        icon: printShape === "circle" ? "fa-circle" : "fa-sparkles",
        price: price,
        checkoutPrice: checkoutPrice,
        blueprintId: req.blueprintId,
        printProviderId: req.printProviderId || null,
        variantId: req.variantId || null,
        position: "front",
        aspectRatio: ar,
        printShape: printShape,
        _isUserRequested: true,
      };
    }

    function addToSessionCatalog(entry) {
      if (!entry || !entry.id) return;
      var current = loadSessionCatalog();
      // Dedupe: same id replaces the previous entry rather than stacking.
      var filtered = current.filter(function(p) { return p.id !== entry.id; });
      filtered.push(entry);
      saveSessionCatalog(filtered);
    }

    // Merge session-catalog entries into PRODUCTS at boot so every downstream
    // lookup (renderProducts, selectProductCard, checkout) treats them as
    // normal products.
    (function hydrateSessionCatalog() {
      var sessionEntries = loadSessionCatalog();
      sessionEntries.forEach(function(entry) {
        if (!entry || !entry.id) return;
        // Skip if already present (e.g., after admin approval injected the
        // same entry into the main catalog).
        var existing = PRODUCTS.find(function(p) { return p.id === entry.id || (entry.blueprintId && p.blueprintId === entry.blueprintId && p.printProviderId === entry.printProviderId && !p._isUserRequested); });
        if (existing) return;
        PRODUCTS.push(entry);
      });
    })();

    // Fetch admin-approved catalog additions and merge them into PRODUCTS.
    // Runs at boot; any session-only entry that has since been approved gets
    // the admin copy — visually distinct because _isUserRequested is absent.
    (function hydrateApprovedCatalog() {
      var apiBase = (typeof API_BASE !== "undefined" && API_BASE) ? API_BASE : "";
      fetch(apiBase + "/api/catalog/approved")
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(data) {
          if (!data || !Array.isArray(data.entries) || !data.entries.length) return;
          var changed = false;
          data.entries.forEach(function(entry) {
            if (!entry || !entry.id) return;
            // If PRODUCTS already has a non-requested entry for this BP+provider,
            // skip — hard-coded catalog wins for consistency.
            var existing = PRODUCTS.find(function(p) {
              if (p._isUserRequested) return false;
              if (p.id === entry.id) return true;
              return entry.blueprintId && p.blueprintId === entry.blueprintId && p.printProviderId === entry.printProviderId;
            });
            if (existing) return;
            // Remove any session-requested placeholder for this BP+provider
            // so we don't show duplicates once the admin approves.
            for (var i = PRODUCTS.length - 1; i >= 0; i--) {
              var p = PRODUCTS[i];
              if (p._isUserRequested && entry.blueprintId && p.blueprintId === entry.blueprintId && p.printProviderId === entry.printProviderId) {
                PRODUCTS.splice(i, 1);
              }
            }
            PRODUCTS.push(entry);
            changed = true;
          });
          if (changed && typeof renderProducts === "function" && state.originalImage) {
            renderProducts();
          }
        })
        .catch(function(e) { console.warn("[catalog] approved fetch failed:", e); });
    })();

    // Per-product gallery-mockup framing. Each entry picks a distinct subset
    // of the shared solar image (state.originalImage) so the gallery reads as
    // variety — a wall of different views of the Sun — rather than the same
    // crop repeated in different outlines. Values are normalized to the source:
    //   zoom:  1.0 fills the frame with the whole image; >1 zooms in; <1 pads.
    //   cx,cy: 0..1, the normalized center of the source rect.
    // Missing entries fall back to a default derived from aspectRatio at draw
    // time, so adding products later doesn't require updating this map.

    // All product IDs are pre-resolved. Mark catalog as ready immediately.
    var catalogResolved = true;

    // ── Font catalog (lazy-loaded from Google Fonts) ────────────
    var FONT_CATALOG = [
      // Sans-Serif
      { name: "Outfit",           category: "Sans-Serif",  gquery: "Outfit:wght@300;400;500;600;700;800" },
      { name: "Inter",            category: "Sans-Serif",  gquery: "Inter:wght@400;500;700" },
      { name: "Montserrat",       category: "Sans-Serif",  gquery: "Montserrat:wght@400;700;900" },
      { name: "Raleway",          category: "Sans-Serif",  gquery: "Raleway:wght@400;700" },
      { name: "Oswald",           category: "Sans-Serif",  gquery: "Oswald:wght@400;700" },
      // Serif
      { name: "Playfair Display", category: "Serif",       gquery: "Playfair+Display:wght@400;700;900" },
      { name: "Merriweather",     category: "Serif",       gquery: "Merriweather:wght@400;700" },
      { name: "Lora",             category: "Serif",       gquery: "Lora:wght@400;700" },
      // Display
      { name: "Bebas Neue",       category: "Display",     gquery: "Bebas+Neue" },
      { name: "Righteous",        category: "Display",     gquery: "Righteous" },
      { name: "Orbitron",         category: "Display",     gquery: "Orbitron:wght@400;700;900" },
      { name: "Audiowide",        category: "Display",     gquery: "Audiowide" },
      // Handwriting
      { name: "Dancing Script",   category: "Handwriting", gquery: "Dancing+Script:wght@400;700" },
      { name: "Caveat",           category: "Handwriting", gquery: "Caveat:wght@400;700" },
      { name: "Pacifico",         category: "Handwriting", gquery: "Pacifico" },
      // Monospace
      { name: "JetBrains Mono",   category: "Monospace",   gquery: "JetBrains+Mono:wght@400;500;700" },
      { name: "Fira Code",        category: "Monospace",   gquery: "Fira+Code:wght@400;700" },
      { name: "Space Mono",       category: "Monospace",   gquery: "Space+Mono:wght@400;700" }
    ];

    var loadedFonts = {};

    // Pre-load fonts that are actively used (Outfit is default body font, JetBrains Mono in footer)
    // Using link elements directly for these to avoid UI delay when user first opens font menu
    (function preloadDefaultFonts() {
      var link1 = document.createElement("link");
      link1.rel = "stylesheet";
      link1.href = "https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800&display=swap";
      document.head.appendChild(link1);

      var link2 = document.createElement("link");
      link2.rel = "stylesheet";
      link2.href = "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&display=swap";
      document.head.appendChild(link2);
    })();

    function loadGoogleFont(fontEntry) {
      if (loadedFonts[fontEntry.name]) return Promise.resolve();
      return new Promise(function(resolve) {
        var link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "https://fonts.googleapis.com/css2?family=" + fontEntry.gquery + "&display=swap";
        link.onload = function() {
          loadedFonts[fontEntry.name] = true;
          // Give the browser a moment to register the font face
          setTimeout(resolve, 50);
        };
        link.onerror = function() { resolve(); }; // don't block on failure
        document.head.appendChild(link);
      });
    }

    function populateFontSelect() {
      var sel = document.getElementById("textFontSelect");
      if (!sel) return;
      sel.innerHTML = "";
      var categories = {};
      FONT_CATALOG.forEach(function(f) {
        if (!categories[f.category]) categories[f.category] = [];
        categories[f.category].push(f);
      });
      Object.keys(categories).forEach(function(cat) {
        var group = document.createElement("optgroup");
        group.label = cat;
        categories[cat].forEach(function(f) {
          var opt = document.createElement("option");
          opt.value = f.name;
          opt.textContent = f.name;
          group.appendChild(opt);
        });
        sel.appendChild(group);
      });
    }

    function populateClockNumbersFontSelect() {
      var sel = document.getElementById("clockNumbersFontSelect");
      if (!sel) return;
      sel.innerHTML = "";
      var categories = {};
      FONT_CATALOG.forEach(function(f) {
        if (!categories[f.category]) categories[f.category] = [];
        categories[f.category].push(f);
      });
      Object.keys(categories).forEach(function(cat) {
        var group = document.createElement("optgroup");
        group.label = cat;
        categories[cat].forEach(function(f) {
          var opt = document.createElement("option");
          opt.value = f.name;
          opt.textContent = f.name;
          group.appendChild(opt);
        });
        sel.appendChild(group);
      });
    }

    // A "wall clock" for clock-FEATURE purposes (numerals, live hands,
    // Clock tab) = the standard wall_clock plus the acrylic wall clock, which
    // gets the same treatment. Shape gates (circular clip/preview) use
    // printShape === "circle" instead and already cover both clocks.
    function _isWallClock(id) {
      return id === "wall_clock" || id === "wall_clock_acrylic";
    }

    function updateClockNumbersButtonVisibility() {
      var clockTab = document.querySelector('.edit-tab[data-tab="clock"]');
      var clockPanel = document.getElementById("tabPanel_clock");
      if (!clockTab || !clockPanel) return;
      if (_isWallClock(state.selectedProduct)) {
        clockTab.classList.remove("hidden");
      } else {
        clockTab.classList.add("hidden");
        // If clock tab was active, switch to Geometry
        if (clockTab.classList.contains("active")) {
          var geometryTab = document.querySelector('.edit-tab[data-tab="geometry"]');
          if (geometryTab) {
            geometryTab.click();
          }
        }
        if (!clockPanel.classList.contains("hidden")) {
          clockPanel.classList.add("hidden");
        }
      }
    }

    // ── DOM refs ─────────────────────────────────────────────────
    var $ = function(sel) { return document.querySelector(sel); };
    var dateInput = $("#solarDate");
    var timeInput = $("#solarTime");

    // Helper: read the time field (HH:MM) and normalise to "HH:MM".
    // Defaults to "12:00" when blank or malformed so backends that don't
    // yet honor the time param see the same noon fallback as before.
    function _solarTimeValue() {
      var raw = (timeInput && timeInput.value) || "";
      var m = /^(\d{1,2}):(\d{2})/.exec(raw);
      if (!m) return "12:00";
      var hh = Math.max(0, Math.min(23, parseInt(m[1], 10) || 0));
      var mm = Math.max(0, Math.min(59, parseInt(m[2], 10) || 0));
      return (hh < 10 ? "0" + hh : "" + hh) + ":" + (mm < 10 ? "0" + mm : "" + mm);
    }
    var wlGrid = $("#wlGrid");
    var progressTrack = $("#progressTrack");
    var progressFill = $("#progressFill");
    var statusMsg = $("#statusMsg");
    var editSection = $("#editSection");
    var imageStage = $("#imageStage");
    var solarImg = $("#solarImg");
    var solarCanvas = $("#solarCanvas");
    // mockups.js needs the editor canvas + the renderCanvas function. Both
    // are owned by this module (canvas is a DOM lookup we just did;
    // renderCanvas is a function-hoisted declaration further down). Pass
    // them through the deps registry now so every later drawProductMockup
    // call has its dependencies satisfied.
    initMockups({ solarCanvas: solarCanvas, renderCanvas: renderCanvas });
    // Live clock hands: the wall_clock mockup draws the hands at the
    // viewer's actual local time (mockups.js), so tick the live preview
    // once a minute to keep them honest. refreshLivePreview() already
    // no-ops when there's nothing to draw; only pay for the redraw when
    // the tab is actually visible.
    setInterval(function () {
      if (_isWallClock(state.selectedProduct) && document.visibilityState === "visible") {
        refreshLivePreview();
      }
    }, 60000);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && _isWallClock(state.selectedProduct)) {
        refreshLivePreview();
      }
    });
    // bundler.js (beta-mode .zip export) needs DOM refs + several helpers.
    // Function refs (renderCanvas, _solarTimeValue, showToast, _scrollToEl,
    // renderProducts) all hoist; vars (API_BASE, CITATIONS) are assigned
    // above. Snapshotting now is safe.
    initBundler({
      solarCanvas:     solarCanvas,
      renderCanvas:    renderCanvas,
      dateInput:       dateInput,
      _solarTimeValue: _solarTimeValue,
      showToast:       showToast,
      API_BASE:        API_BASE,
      CITATIONS:       CITATIONS,
      _scrollToEl:     _scrollToEl,
      renderProducts:  renderProducts,
      installModalFocusTrap: installModalFocusTrap,
    });
    var cropOverlay = $("#cropOverlay");
    var productSection = $("#productSection");
    var productGrid = $("#productGrid");
    // Real-price cache for the product grid (see the full comment further
    // down near _ensureRealPricesLoaded). Declared here, early, because
    // renderProducts() has a synchronous call site below that can fire
    // before a `var` declared later in module-eval order would have run
    // its initializer — function declarations hoist fully, plain `var`
    // assignments don't.
    var _productPriceCache = {};   // productId -> formatted "$X.XX" string
    var _cheapestCostsPromise = null;
    // Same early-hoist reason as _productPriceCache just above:
    // getSelectedVariantForProduct() (via renderProducts()'s eager pre-
    // image grid render, and other early synchronous callers) reads
    // variantCache before this file's normal declaration point further
    // down would have run. A share-link's product param can make
    // state.selectedProduct truthy this early too, which drives those
    // early callers down the variant-lookup branch instead of the
    // no-product-yet skip they normally take.
    var variantCache = {};        // keyed by "blueprintId_printProviderId" → variant array
    var variantFetchInFlight = {}; // deduplication: same key → shared in-flight Promise
    var variantPricingCache = {}; // keyed by "blueprintId_printProviderId" → { variantId: { cost, price } }
    var variantPricingFetchInFlight = {};
    var checkoutProgress = $("#checkoutProgress");
    var btnBuyInEditor = $("#btnBuyInEditor");
    var orderStatus = $("#orderStatus");
    var toastEl = $("#toast");
    var backendBanner = $("#backendBanner");
    var cspNotice = $("#cspNotice");

    // ── Init date ────────────────────────────────────────────────
    (function initDate() {
      dateInput.min = "2010-05-15";
      // Stand-in until /api/data_frontier answers: UTC today minus 14. The
      // archive lag passed 7 days (8 on 2026-12-18), so today-7 offered a day
      // with no data whenever the frontier fetch was slow.
      var maxD = new Date();
      maxD.setUTCDate(maxD.getUTCDate() - 14);
      dateInput.max = maxD.toISOString().split("T")[0];
      // Hide wavelength tiles until the user actively picks a date.
      updateWavelengthSectionDateState();
      // …then replace that guess with the archive's REAL frontier. JSOC's
      // ingest lag drifts (measured 7 days on 2026-08-09), and the two
      // pickers used to hardcode different guesses — the birthday card's
      // today-1 let a beta tester pick a date with no data and hit an
      // error. Both now track /api/data_frontier; the static value above
      // stands in until it answers, and stands if it never does.
      _applyDataFrontier();
    })();

    // Shared by both date pickers. Cached per page load; failure is silent
    // (the conservative static bound remains in force).
    var _dataFrontier = null;
    function _applyDataFrontier(attempt) {
      attempt = attempt || 1;
      var apply = function (f) {
        // No date means no answer: throw so the retry below runs.
        if (!f || !f.latest) throw new Error("no frontier");
        _dataFrontier = f;
        try {
          if (dateInput) dateInput.max = f.latest;
          if (f.earliest && dateInput) dateInput.min = f.earliest;
          var bday = document.getElementById("vibeBirthdayInput");
          if (bday) {
            bday.max = f.latest;
            if (f.earliest) bday.min = f.earliest;
          }
          // Replace the static "through yesterday" guess with the real
          // frontier once it's known, so the copy never promises a date
          // newer than the archive can actually serve (JSOC's ingest lag
          // drifts; see the comment above initDate()).
          var hint = document.getElementById("vibeBirthdayHint");
          if (hint) {
            var latestHuman = new Date(f.latest + "T12:00:00").toLocaleDateString(
              undefined, { month: "long", day: "numeric", year: "numeric" });
            hint.textContent = "Any date from May 15, 2010 through " + latestHuman +
              ". Leave the time blank and we'll pick the day's best moment.";
          }
        } catch (_e) {}
      };
      if (_dataFrontier) { apply(_dataFrontier); return; }
      fetchWithTimeout(API_BASE + "/api/data_frontier", {}, 12000)
        .then(function (r) { return r.json(); })
        .then(apply)
        .catch(function () {
          // Keep the static bound for now, and try again: a busy or waking
          // backend should not pin the picker to the stand-in for the visit.
          if (attempt < 4) setTimeout(function () { _applyDataFrontier(attempt + 1); }, 10000 * attempt);
        });
    }

    // ── Birthday Sun CTA wiring ──────────────────────────────────
    // Above-the-fold gifting shortcut: type a date → it populates
    // the canonical date input below, reveals the wavelength grid,
    // and scrolls the user down to it. Beta personas Riley (Gen Z
    // social) and Jordan (founder) both flagged birthday/anniversary
    // as the dominant conversion path; this surfaces it as the
    // primary entry without removing the standard date+wavelength
    // flow underneath.
    (function initBirthdayCta() {
      var form = document.getElementById("birthdayCtaForm");
      var input = document.getElementById("birthdayCtaInput");
      if (!form || !input || !dateInput) return;
      // Mirror the same min/max constraints as the main date input —
      // AIA first light to one week ago.
      input.min = dateInput.min;
      input.max = dateInput.max;
      form.addEventListener("submit", function(e) {
        e.preventDefault();
        var v = (input.value || "").trim();
        if (!v) {
          input.focus();
          return;
        }
        // Push the value into the canonical date input and dispatch
        // a 'change' event so any listeners (wavelength tile reveal,
        // thumb cache warmups, etc.) see it.
        dateInput.value = v;
        dateInput.dispatchEvent(new Event("change", { bubbles: true }));
        // Reveal the wavelength grid + scroll to it so the user
        // sees the next step. wlGrid has the .hidden class until
        // a date is picked; clearing it on change isn't this CTA's
        // job — updateWavelengthSectionDateState() handles it —
        // but we still need to scroll into view.
        var wlGrid = document.getElementById("wlGrid");
        if (wlGrid) {
          try { _scrollToEl(wlGrid, "start"); }
          catch (_e) { wlGrid.scrollIntoView(); }
        }
      });
    })();

    // ── Reorder workflow: keep the product section ahead of the editor ──
    // Moves the product section before the edit section in the DOM so the
    // reading order matches the funnel. Step badge numbers are NOT set
    // here: index.html is the single source of truth for them.
    //
    // This function used to hardcode product(1) → image(2) → editor(3),
    // written when the funnel was product-first. The 2026-08-09 reorder
    // made the funnel image-first and renumbered the badges in the markup
    // (image=1, product=2), but this overwrite survived and silently put
    // them back every load — so a pristine visitor landed on the image
    // step wearing badge "2" with step 1 hidden. That is the "2 before 1"
    // report from the 2026-08-10 cart QA; the step machine was never the
    // cause. Fixing it here keeps markup and funnel in agreement, and any
    // future reorder is a markup-only edit.
    function reorderWorkflow() {
      var container = productSection.parentNode;
      // Move product section before edit section in DOM order
      container.insertBefore(productSection, editSection);
      // Both sections start hidden; productSection shown when wavelength selected,
      // editSection shown when a product card is clicked.
    }
    reorderWorkflow();

    // ── Context-aware product-section header ─────────────────────
    // When the editor is open, the product grid below the editor reads as
    // "also consider these" inspiration — not the primary chooser. Swap the
    // title and intro copy accordingly so it stops nagging the user to pick.
    function updateProductSectionHeader() {
      var title = document.getElementById("productSectionTitle");
      var intro = document.getElementById("productSectionIntro");
      if (!title || !intro) return;
      var editorOpen = editSection && !editSection.classList.contains("hidden");
      // Both strings must stay honest about whose Sun the cards show. Since
      // the grid moved to pre-rendered Printify photography, a card shows the
      // archive Sun that product was warmed with, NOT the user's pick \u2014 their
      // Sun is on the editor canvas and in the size modal.
      if (editorOpen && state.selectedProduct) {
        title.textContent = "Product examples";
        intro.innerHTML = "Stock photos of each product, every one with a different Sun. Yours is on the canvas above \u2014 click any card to print it on something else.";
      } else {
        title.textContent = "Choose your product";
        intro.innerHTML = "Real product photos, each showing a different Sun from the archive. Click <strong>Choose variant</strong> to see <strong>your</strong> Sun on one.";
      }
    }

    // ── Product selection via event delegation ──────────────────
    function selectProductCard(productId) {
      var product = PRODUCTS.find(function(p) { return p.id === productId; });
      if (!product) return;

      state.selectedProduct = productId;

      // Clear clock numbers when switching away from a clock product
      if (!_isWallClock(productId) && state.clockNumbers) {
        state.clockNumbers = null;
        var clockPanel = document.getElementById("tabPanel_clock");
        if (clockPanel) clockPanel.classList.add("hidden");
      }

      // Update selected visual state on product cards
      productGrid.querySelectorAll(".product-card").forEach(function(c) { c.classList.remove("selected"); });
      var selectedCard = productGrid.querySelector('.product-card[data-product-id="' + productId + '"]');
      if (selectedCard) selectedCard.classList.add("selected");

      // Determine crop ratio from effective aspect ratio (variant-specific if loaded, else product default)
      var ar0 = getEffectiveAspectRatio(product);
      var ratio = ar0 ? (ar0.w + ":" + ar0.h) : "1:1";
      state.cropRatio = ratio;

      // Reset pan to ref center, zoom 100% so the fixed frame shows centered image
      var ref = state.originalImage;
      if (ref) {
        var rw = state.rotation % 180 !== 0 ? ref.naturalHeight : ref.naturalWidth;
        var rh = state.rotation % 180 !== 0 ? ref.naturalWidth : ref.naturalHeight;
        state.panX = rw / 2;
        state.panY = rh / 2;
      } else {
        state.panX = 0;
        state.panY = 0;
      }
      // Default cropZoom = 100 (image cover-fits the canvas). A product
      // may override with `initialCropZoom` when its print panel is so
      // extreme that the default leaves big empty bands — e.g. crew
      // socks (1:2.83) zoom to ~136 so the canvas shows the largest
      // sock-aspect rectangle inscribed within the solar disk.
      var initialZoom = (typeof product.initialCropZoom === "number" && product.initialCropZoom > 0)
        ? product.initialCropZoom
        : 100;
      state.cropZoom = initialZoom;
      var cropSlider = $("#cropSlider");
      var cropVal = $("#cropVal");
      if (cropSlider) { cropSlider.value = initialZoom; }
      if (cropVal) { cropVal.textContent = initialZoom + "%"; }

      // Show variant options for this product (no scroll, no edit section reveal)
      if (selectedCard) showVariantPanel(product, selectedCard);

      var toastAR = getEffectiveAspectRatio(product);
      if (toastAR) {
        showToast("Editing for " + product.name + " (" + toastAR.w + ":" + toastAR.h + ")");
      }

      // Resize preview pane to product aspect ratio, then redraw canvas (so both match selection)
      if (typeof updateSelectedProductPreview === "function") updateSelectedProductPreview(product);
      if (typeof updateClockNumbersButtonVisibility === "function") updateClockNumbersButtonVisibility();
      if (typeof renderCanvas === "function") renderCanvas();
    }

    // Event delegation on the product grid (and the user-requested grid, so
    // requested-product cards behave identically to catalog cards). Clicking
    // anywhere on the card toggles its variant pane — same action as the
    // Select disclosure button — so the whole card is a single, forgiving
    // target for "show me the variants of this."
    function _bindGridEvents(gridEl) {
      if (!gridEl) return;
      // Card body (non-button) click + Enter both go to the modal picker too,
      // so the entire card is a consistent "open the variant chooser" target.
      // Variant-panel internals still bubble through their own handlers; the
      // disclosure button's own click handler runs first when clicking it.
      function _cardOpenPicker(card) {
        var productId = card.dataset.productId;
        if (!productId) return;
        var product = PRODUCTS.find(function(p) { return p.id === productId; });
        if (!product) return;
        var btn = card.querySelector(".product-select-btn");
        if (btn && btn.disabled) return;
        // Product-first refactor: drop the !state.originalImage gate. The
        // user picks a product BEFORE an image exists; the variant modal
        // gracefully handles a null source image (canvas mockup is empty
        // but the price + size + colour controls all work).
        if (!product.blueprintId || !product.printProviderId) return;
        // Merged product (e.g. mug): pick a colour first, which resolves to
        // the real child product, then run the normal commit/editor flow.
        if (product.colorOptions && product.colorOptions.length > 1 &&
            typeof showColorChooser === "function") {
          showColorChooser(product);
          return;
        }
        showConfirmSelectModal(product, function() { commitProductSelection(product); });
      }
      gridEl.addEventListener("click", function(e) {
        if (e.target.closest(".variant-panel")) return;
        if (e.target.closest(".product-buy-btn")) return;
        var card = e.target.closest(".product-card");
        if (!card) return;
        _cardOpenPicker(card);
      });
      gridEl.addEventListener("keydown", function(e) {
        var card = e.target.closest(".product-card");
        if (!card || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        e.stopPropagation();
        _cardOpenPicker(card);
      });
    }
    _bindGridEvents(productGrid);
    _bindGridEvents(document.getElementById("userRequestsGrid"));

    // ── Side-by-side product preview — persistent canvas approach ──
    // livePreviewCanvas is created once on product selection and reused
    // on every renderCanvas() call so edits are reflected in real-time
    // without any DOM churn.
    var livePreviewCanvas = null;

    // Single source of truth for the primary CTA's label.
    //
    // Honest CTA: this click does NOT charge. It uploads the print file,
    // creates the Printify product, publishes it to Shopify, and then hands
    // the user a SEPARATE "Complete Purchase on Shopify" button where money
    // actually changes hands. "Buy now" implied an order was being submitted.
    //
    // It also has to be re-runnable: BETA_MODE starts fail-secure `true` and
    // only flips when /store-config answers. On a deep link the product is
    // selected before that fetch resolves, so the beta label gets painted —
    // and _applyBetaModeUI early-returns once BETA_MODE is false, so nothing
    // put the real label back. Result: an orange CTA reading "Download your
    // design" that actually started a real checkout. loadStoreConfig now
    // calls this on resolve.
    function _syncBuyLabel() {
      var lbl = document.getElementById("btnBuyLabel");
      if (!lbl) return;
      if (BETA_MODE) { lbl.textContent = "Download your design"; return; }
      var product = (typeof _currentSelectedProductObj === "function")
        ? _currentSelectedProductObj() : null;
      var price = "";
      try {
        if (product) {
          var v = (typeof getSelectedVariantForProduct === "function")
            ? getSelectedVariantForProduct(product.id) : null;
          price = (typeof priceForVariantDisplay === "function")
            ? (priceForVariantDisplay(product, v) || "") : "";
          if (!price) price = product.price || "";
        }
      } catch (_e) { price = (product && product.price) || ""; }
      lbl.textContent = price ? ("Continue to checkout · " + price) : "Continue to checkout";
    }

    // Called once when the user selects a product: sets labels and creates
    // the persistent canvas inside the preview pane.
    function updateSelectedProductPreview(product) {
      var previewPane = document.getElementById("selectedProductPreview");
      // Sticky bottom action bar (contains btnPreviewMockup +
      // btnBuyInEditor). Lives in its own DOM region now, so we
      // toggle its visibility in lockstep with the preview pane —
      // the action bar only makes sense once a product is selected.
      var actionBar = document.getElementById("editorActionBar");
      if (!previewPane) return;
      if (!product) {
        previewPane.classList.add("hidden");
        if (actionBar) actionBar.classList.add("hidden");
        livePreviewCanvas = null;
        return;
      }
      previewPane.classList.remove("hidden");
      if (actionBar) actionBar.classList.remove("hidden");
      previewPane.querySelector(".preview-product-name").textContent = product.name;
      var ar = getEffectiveAspectRatio(product);
      var arSimple = ar ? simplifyAspectRatio(ar.w, ar.h) : null;
      var ratioText = arSimple ? arSimple.w + ":" + arSimple.h : "flexible";
      previewPane.querySelector(".preview-product-ratio").textContent = "Aspect ratio: " + ratioText;

      // Purchase framing (launch review B2): the CTA reads as a normal
      // buy action, not an internal "create a product" publishing step.
      //
      // The price used to be omitted here on the assumption that it "lives in
      // the preview pane" — it does not. Two independent usability testers
      // (2026-07-28) reached the pre-purchase screen and found no dollar
      // amount anywhere on it (`innerText.match(/\$\d+\.\d\d/g)` → []), and
      // BOTH said they would not press an orange Buy button without knowing
      // the charge. Show the real price for the selected variant on the CTA.
      // In beta mode the button is a local "Download Your Design" — leave
      // the label untouched and let _applyBetaModeUI() reassert it.
      _syncBuyLabel();
      if (BETA_MODE && typeof _applyBetaModeUI === "function") _applyBetaModeUI();

      // Create (or reuse) the persistent preview canvas.
      // Always use a square canvas — the product shape drawn inside it communicates
      // the proportions without distorting the illustration by squashing the canvas itself.
      // 2026-05-22: on mobile (≤749 px) the preview pane becomes the
      // PRIMARY visual (image-stage is hidden via CSS), so pump the
      // backing-store resolution to keep the upscaled render crisp.
      // 2026-05-25: also bumped for single-preview-mode, which makes
      // the preview pane the primary visual on EVERY viewport — the
      // editor canvas is hidden by default. A 260-px backing store
      // upscaled to ~600 px on screen reads blurry; 720 px gives a
      // 1.2× supersample for the typical desktop pane size, ~1.0×
      // for mobile after the CSS aspect-ratio: 1/1 promotion.
      // Flip the single-preview body class BEFORE computing pw so
      // the first updateSelectedProductPreview call also gets the
      // bumped resolution (otherwise the user sees a 260-px backing
      // upscaled to 700+ px until the next refresh fires).
      if (!document.body.classList.contains("single-preview-mode")
          && !/[?&]legacy-canvas=1\b/.test(window.location.search)) {
        document.body.classList.add("single-preview-mode");
      }
      var mockupContainer = previewPane.querySelector(".preview-mockup");
      var existing = mockupContainer.querySelector("canvas.live-preview-canvas");
      var _isMobileEditor = window.matchMedia && window.matchMedia("(max-width: 749px)").matches;
      var _isSinglePreview = document.body.classList.contains("single-preview-mode");
      var pw;
      if (_isSinglePreview) {
        pw = 720;
      } else if (_isMobileEditor) {
        pw = 360;
      } else {
        pw = 260;
      }
      var ph = pw;
      if (!existing) {
        mockupContainer.innerHTML = "";
        existing = document.createElement("canvas");
        existing.className = "live-preview-canvas";
        existing.width = pw;
        existing.height = ph;
        mockupContainer.appendChild(existing);
      } else {
        existing.width = pw;
        existing.height = ph;
      }
      // Circular preview for round products — wall_clock plus any user-
      // requested product tagged with `printShape === "circle"`.
      if (product.id === "wall_clock" || product.printShape === "circle") {
        existing.classList.add("circular");
      } else {
        existing.classList.remove("circular");
      }
      livePreviewCanvas = existing;


      // Variant selector: load variants and show dropdown so user can override in place
      updatePreviewVariantSelector(product);
      // Dual-panel layout toggle: only shown for throw_pillow / journal
      updatePreviewLayoutToggle(product);
      // Draw immediately so the preview isn't blank on first select
      refreshLivePreview();
      updatePreviewPaneMockupState();
    }


    // Redraw the preview pane fake mockup: same product shape as grid cards (with variant), scaled to fit.
    function refreshLivePreview() {
      if (!livePreviewCanvas || !state.originalImage || solarCanvas.width === 0) return;
      var product = PRODUCTS.find(function(p) { return p.id === state.selectedProduct; });
      if (!product) return;

      var pw = livePreviewCanvas.width;
      var ph = livePreviewCanvas.height;
      var lctx = livePreviewCanvas.getContext("2d");
      lctx.clearRect(0, 0, pw, ph);

      // Scale the 160×160 mockup coordinate space to fill the square canvas.
      // Using the full canvas dimension (pw/160) so the illustration is as large as possible.
      var scale = pw / 160;
      lctx.save();
      lctx.scale(scale, scale);
      var variant = getSelectedVariantForProduct(product.id);
      drawProductMockup(lctx, product.id, 160, 160, variant);
      lctx.restore();
    }

    function updatePreviewPaneMockupState() {
      var previewPane = document.getElementById("selectedProductPreview");
      var btn = document.getElementById("btnPreviewMockup");
      if (!previewPane || !btn) return;
      if (!state.selectedProduct) return;
      var productId = state.selectedProduct;
      var hasRealMockup = state.mockups[productId] && state.mockups[productId].images && state.mockups[productId].images.length > 0;
      var mockupContainer = previewPane.querySelector(".preview-mockup");
      var labelEl = btn.querySelector(".btn-preview-mockup-label");

      if (hasRealMockup) {
        var images = state.mockups[productId].images;
        var slideIdx = state.mockupSlideIndex[productId] || 0;
        if (slideIdx >= images.length) slideIdx = 0;
        state.mockupSlideIndex[productId] = slideIdx;

        // Hide canvas preview
        var canvasEl = mockupContainer.querySelector("canvas.live-preview-canvas");
        if (canvasEl) canvasEl.style.display = "none";

        // Build slideshow container if needed
        var slideshow = mockupContainer.querySelector(".mockup-slideshow");
        if (!slideshow) {
          slideshow = document.createElement("div");
          slideshow.className = "mockup-slideshow";

          var slideImg = document.createElement("img");
          slideImg.className = "preview-real-mockup";
          slideImg.alt = "Real mockup";
          slideshow.appendChild(slideImg);

          // Translucent "loading next mockup" overlay. Printify's CDN takes
          // noticeable time to serve a fresh mockup — without this, clicking
          // next/prev left the stale image on screen during the fetch and
          // the UI felt broken. Shown on nav-click, hidden on img load/error.
          var slideLoader = document.createElement("div");
          slideLoader.className = "slide-loader hidden";
          slideLoader.innerHTML = '<span class="slide-spinner"></span>';
          slideshow.appendChild(slideLoader);

          var prevBtn = document.createElement("button");
          prevBtn.className = "slide-nav slide-prev";
          prevBtn.innerHTML = "&#8249;";
          prevBtn.setAttribute("aria-label", "Previous mockup");
          slideshow.appendChild(prevBtn);

          var nextBtn = document.createElement("button");
          nextBtn.className = "slide-nav slide-next";
          nextBtn.innerHTML = "&#8250;";
          nextBtn.setAttribute("aria-label", "Next mockup");
          slideshow.appendChild(nextBtn);

          var slideCounter = document.createElement("div");
          slideCounter.className = "slide-counter";
          slideshow.appendChild(slideCounter);

          // Wire load/error on the single <img> so any subsequent src change
          // (from either button) clears the loader when the new image lands.
          function hideSlideLoader() { slideLoader.classList.add("hidden"); }
          function showSlideLoader() { slideLoader.classList.remove("hidden"); }
          slideImg.addEventListener("load", hideSlideLoader);
          slideImg.addEventListener("error", hideSlideLoader);

          function navSlide(delta) {
            var pid = state.selectedProduct;
            var imgs = state.mockups[pid] && state.mockups[pid].images || [];
            if (imgs.length < 2) return;
            var idx = (state.mockupSlideIndex[pid] || 0) + delta;
            if (idx < 0) idx = imgs.length - 1;
            if (idx >= imgs.length) idx = 0;
            state.mockupSlideIndex[pid] = idx;
            showSlideLoader();
            var imgEl = slideshow.querySelector(".preview-real-mockup");
            imgEl.src = imgs[idx].src;
            slideshow.querySelector(".slide-counter").textContent = (idx + 1) + " / " + imgs.length;
            // If the browser served the image from cache, load may have
            // already fired before we attached the listener for this change.
            if (imgEl.complete && imgEl.naturalWidth > 0) hideSlideLoader();
          }

          prevBtn.addEventListener("click", function() { navSlide(-1); });
          nextBtn.addEventListener("click", function() { navSlide(+1); });

          mockupContainer.appendChild(slideshow);
        }

        // Update current slide
        slideshow.querySelector(".preview-real-mockup").src = images[slideIdx].src;
        slideshow.style.display = "";

        var ctrEl = slideshow.querySelector(".slide-counter");
        var prevBtnEl = slideshow.querySelector(".slide-prev");
        var nextBtnEl = slideshow.querySelector(".slide-next");
        if (images.length > 1) {
          ctrEl.textContent = (slideIdx + 1) + " / " + images.length;
          ctrEl.style.display = "";
          prevBtnEl.style.display = "";
          nextBtnEl.style.display = "";
        } else {
          ctrEl.style.display = "none";
          prevBtnEl.style.display = "none";
          nextBtnEl.style.display = "none";
        }

        // Mobile (image-stage hidden): "View live edit" reads more
        // clearly than "Reset to mock mockup" — on a phone the
        // preview pane IS the canvas, so the toggle is the back-out
        // affordance Gilly described in the audit.
        var _isMobileLbl = window.matchMedia && window.matchMedia("(max-width: 749px)").matches;
        if (labelEl) labelEl.textContent = _isMobileLbl ? "Back to live edit" : "Reset to canvas preview";
        btn.title = "Switch back to the live canvas preview.";
      } else {
        var slideshowEl = mockupContainer.querySelector(".mockup-slideshow");
        if (slideshowEl) slideshowEl.style.display = "none";
        var canvasEl = mockupContainer.querySelector("canvas.live-preview-canvas");
        if (canvasEl) canvasEl.style.display = "";
        if (labelEl) labelEl.textContent = "See it on the real product";
        btn.title = "Generate a real Printify mockup for this product.";
      }
    }

    // ── Deselect product (✕ button in the preview panel) ────────
    var btnDeselectProduct = document.getElementById("btnDeselectProduct");
    if (btnDeselectProduct) {
      btnDeselectProduct.addEventListener("click", function() {
        // Only reachable via ?legacy-canvas=1 — the X is CSS-hidden in
        // single-preview-mode. Classic deselect: hide pane + editor.
        state.selectedProduct = null;
        state.uploadedPrintifyId = null;
        state.uploadedPrintifyIdRaw = null;
        state.uploadedPrintifyIdFiltered = null;
        var previewPanel2 = document.getElementById("selectedProductPreview");
        if (previewPanel2) previewPanel2.classList.add("hidden");
        var actionBar = document.getElementById("editorActionBar");
        if (actionBar) actionBar.classList.add("hidden");
        if (editSection) editSection.classList.add("hidden");
        renderCanvas();
        updateProductSectionHeader();
        var productSection = document.getElementById("productSection");
        if (productSection) _scrollToEl(productSection, "start");
      });
    }

    // ── Change wavelength navigation button (in Adjust tab) ─────
    var btnChangeWavelength = document.getElementById("btnChangeWavelength");
    if (btnChangeWavelength) {
      btnChangeWavelength.addEventListener("click", function() {
        // The vibe-grid + configSection live on step "image"; they're
        // display:none on step "editor". Hop back to the image step first
        // (otherwise the scroll target is invisible and the button looks
        // dead).
        if (typeof setStep === "function" && state.currentStep !== "image") {
          setStep("image");
        }
        // Beta feedback (2026-08-09, Kyreon): returning here to browse
        // must not auto-yank back to the editor the moment any image
        // load lands — hold the step until the user explicitly
        // continues (breadcrumb pill / commitImageChoice).
        state.holdImageStep = true;
        // One-tick defer so the body-class swap can repaint the now-
        // visible section before we expand + scroll. setTimeout, not
        // rAF (rAF freezes on hidden tabs — house rule since PR #48).
        setTimeout(function() {
          // Same beta report: the button SAYS "time & wavelength" but
          // landed on the famous-moment cards, and the tester read
          // those as "the wavelengths". Land on the actual fine-tune
          // section, expanded.
          var cfg = document.getElementById("configSection");
          if (cfg) {
            cfg.classList.remove("section-collapsed");
            var tog = document.getElementById("configSectionToggle");
            if (tog) tog.setAttribute("aria-expanded", "true");
            _scrollToEl(cfg, "start");
            return;
          }
          var wlGrid = document.getElementById("wlGrid")
                    || document.querySelector(".vibe-grid-section");
          if (wlGrid) _scrollToEl(wlGrid, "start");
          else scrollToTarget(0, {});
        }, 0);
      });
    }

    // ── Start over from scratch ──────────────────────────────────
    // Wipe every persisted choice and reload as a clean first visit.
    // Reuses the sanctioned ?fresh=1 switch (clears storage BEFORE any
    // restore path runs — see the bootstrap reset above), which also
    // sidesteps the pagehide re-persist that defeats a manual clear.
    function _startOver() {
      try { localStorage.clear(); sessionStorage.clear(); } catch (_e) {}
      // ?fresh=1 clears again pre-restore, belt-and-suspenders against
      // the pagehide re-persist race.
      window.location.assign(window.location.pathname + "?fresh=1");
    }
    // Wire every Start-over control (breadcrumb on desktop + editor nav on
    // mobile both carry .js-start-over).
    document.querySelectorAll(".js-start-over").forEach(function (b) {
      b.addEventListener("click", function () {
        // Confirm — this discards the current design. Prevents an
        // accidental tap from wiping work (don't-simplify-away: data loss).
        showModal(
          "Start over?",
          "This clears your current image, product, and edits.",
          function () { _startOver(); },
          "Start over"
        );
      });
    });

    // Re-open the variant picker for the currently-selected product.
    // Falls back to clicking the matching product card's "Pick a
    // variant" button if showConfirmSelectModal isn't reachable yet
    // (it's defined later in the IIFE; the button lookup runs at
    // page-init time but the click handler runs much later).
    var btnChangeVariant = document.getElementById("btnChangeVariant");
    if (btnChangeVariant) {
      btnChangeVariant.addEventListener("click", function() {
        if (!state.selectedProduct) {
          showToast("Pick a product first.", "error");
          return;
        }
        var product = (typeof PRODUCTS !== "undefined")
          ? PRODUCTS.find(function(p) { return p.id === state.selectedProduct; })
          : null;
        // For a merged product (mug), "Change variant" should re-open the
        // colour chooser so the user can switch White↔Black, not the
        // single-variant modal of whichever colour is active.
        var _mergedParent = (typeof PRODUCTS !== "undefined") ? PRODUCTS.find(function(pp) {
          return pp.colorOptions && pp.colorOptions.some(function(c) { return c.productId === state.selectedProduct; });
        }) : null;
        // If state.selectedProduct already IS a merged parent (i.e. the
        // product object itself has colorOptions), open the chooser on
        // it directly.
        if (!_mergedParent && product && product.colorOptions && product.colorOptions.length) {
          _mergedParent = product;
        }
        if (_mergedParent && typeof showColorChooser === "function") {
          showColorChooser(_mergedParent);
          return;
        }
        if (product && typeof showConfirmSelectModal === "function") {
          // Direct modal entry from the editor. On commit, refresh the editor
          // in place so the new variant's mockup + price appear immediately —
          // previously this was a no-op, so the user had to click elsewhere to
          // see the change.
          showConfirmSelectModal(product, function() {
            if (typeof scheduleCanvasRender === "function") scheduleCanvasRender();
            if (typeof scheduleMockupRefresh === "function") scheduleMockupRefresh();
            if (typeof loadVariantPricing === "function") loadVariantPricing(product);
            if (typeof updateBuyButtonState === "function") updateBuyButtonState();
            if (typeof _renderBreadcrumb === "function") _renderBreadcrumb();
          });
          return;
        }
        // No fallback to card-click — on step "editor" the product
        // card is hidden, so clicking it just scrolled the page (the
        // bug Gilly hit). Toast instead.
        showToast("Variant picker isn't ready yet — try again in a moment.", "error");
      });
    }

    var btnChangeProduct = document.getElementById("btnChangeProduct");
    if (btnChangeProduct) {
      btnChangeProduct.addEventListener("click", function() {
        // productSection is hidden on step "editor" (body-class CSS).
        // Hop back to step "product" so the section becomes visible,
        // then scroll to its header on the next frame.
        if (typeof setStep === "function" && state.currentStep !== "product") {
          setStep("product");
        }
        requestAnimationFrame(function() {
          var productSec = document.getElementById("productSection");
          if (productSec) _scrollToEl(productSec, "start");
        });
      });
    }

    var btnPreviewMockup = document.getElementById("btnPreviewMockup");
    if (btnPreviewMockup) {
      // ── Button loading-state helpers ──────────────────────────
      // The button shows a spinner + "Generating mockup…" label while
      // a generation is in flight. We track the call with a token so a
      // stale settle from an aborted run can't clear a fresh spinner.
      var _mockupCallToken = 0;
      // Hard ceiling: if onDone never fires (e.g. a fetch hangs past
      // its own 90s timeout) we still clear the spinner after this
      // long so the button isn't stuck forever. Generous because the
      // upload+mockup chain can take ~60s for big canvases.
      var MOCKUP_BUTTON_WATCHDOG_MS = 150000;
      var _mockupWatchdog = null;
      function _setMockupBtnLoading(loading) {
        var labelEl = btnPreviewMockup.querySelector(".btn-preview-mockup-label");
        if (loading) {
          btnPreviewMockup.classList.add("is-loading");
          btnPreviewMockup.setAttribute("aria-busy", "true");
          btnPreviewMockup.disabled = true;
          if (labelEl) labelEl.textContent = "Generating mockup…";
        } else {
          btnPreviewMockup.classList.remove("is-loading");
          btnPreviewMockup.removeAttribute("aria-busy");
          btnPreviewMockup.disabled = false;
          // Don't force the label here — updatePreviewPaneMockupState()
          // resets it to either "Generate real mockup" or "Reset to mock
          // mockup" based on whether the cache landed.
          if (typeof updatePreviewPaneMockupState === "function") updatePreviewPaneMockupState();
        }
      }
      btnPreviewMockup.addEventListener("click", function() {
        // Belt-and-suspenders double-click guard. A QA tester flagged
        // "Disable+spinner on mousedown, not after fetch resolves"
        // because a rapid double-tap on the live storefront would
        // fire two Printify product-create jobs — that's REAL MONEY
        // per click. We disable as the literal first action of the
        // handler so even synchronous slow-paths (DOM lookups,
        // conditional branches below) can't open a window for a
        // second click to slip in before _setMockupBtnLoading(true).
        if (btnPreviewMockup.disabled || btnPreviewMockup.dataset.busy === "1") return;
        btnPreviewMockup.dataset.busy = "1";
        function _unbusy() { btnPreviewMockup.dataset.busy = ""; }
        if (!state.selectedProduct) { _unbusy(); return; }
        var productId = state.selectedProduct;
        var hasRealMockup = state.mockups[productId] && state.mockups[productId].images && state.mockups[productId].images.length > 0;
        if (hasRealMockup) {
          delete state.mockups[productId];
          delete state.mockupsRaw[productId];
          delete state.mockupsFiltered[productId];
          if (typeof renderProducts === "function") renderProducts();
          updatePreviewPaneMockupState();
          refreshLivePreview();
          if (typeof updateBuyButtonState === "function") updateBuyButtonState();
          showToast("Reset to canvas preview — mockup cleared.");
          _unbusy();
        } else {
          // FITS-quality gate: don't burn a Printify mockup on a JPG-
          // resolution canvas, and warn the user if HQ is still
          // rendering. The gate fires the callback synchronously on
          // hq_ready, asynchronously (via confirm modal) on mq_ready,
          // and not at all on jpg_only / no_image (which show their
          // own info modal). The mockup work moves into
          // _proceedWithMockup() so it can fire from either path.
          function _proceedWithMockup() {
            // Disable the button BEFORE any further work so a second click
            // can't sneak in between the conditionals above and the
            // _setMockupBtnLoading(true) call below.
            btnPreviewMockup.disabled = true;
            // Determine the correct variant bucket from the active filter.
            //   "jpg" / "raw" science  →  "raw"   (non-filtered Helioviewer/science slot)
            //   "rhef"                 →  "filtered" (science-processed slot)
            // HQ Filtered ("hq_rhef") IS filtered — the old check only matched
            // "rhef", so viewing HQ Filtered bucketed the mockup as "raw".
            // That both mislabelled the upload and desynced the cache from the
            // display alias in updateMockupDisplay(), which is how the button
            // could land on an already-cached entry and silently no-op
            // ("clicking generate mockup appears to do nothing" — Conner,
            // 2026-07-26, who was on HQ Filtered at the time).
            var mockupVariant = (state.editorFilter === "rhef" || state.editorFilter === "hq_rhef")
              ? "filtered" : "raw";

            // ALWAYS clear the cached upload ID for this variant before generating
            // a single-product mockup.  Without this, if the user resets and regenerates
            // (or changes the filter between attempts), the old upload ID for a stale
            // canvas export would be reused instead of uploading the current canvas.
            var mkUploadKey = (mockupVariant === "filtered") ? "uploadedPrintifyIdFiltered" : "uploadedPrintifyIdRaw";
            state[mkUploadKey] = null;
            if (mockupVariant === "raw") state.uploadedPrintifyId = null; // legacy alias

            if (typeof autoGenerateMockups === "function") {
              _setMockupBtnLoading(true);
              var myToken = ++_mockupCallToken;
              if (_mockupWatchdog) clearTimeout(_mockupWatchdog);
              _mockupWatchdog = setTimeout(function() {
                // Clear the busy/loading state UNCONDITIONALLY. Tom QA
                // round-2: if a stale token's clearTimeout lost the race
                // (timer already queued before the next click cleared it),
                // the old token-gated branch skipped _unbusy() and the
                // button stayed dataset.busy="1" forever — user had to
                // reload. Un-busying when already clear is harmless.
                _setMockupBtnLoading(false);
                _unbusy();
                // Only the CURRENT call should paint the "taking longer"
                // status — a superseded call's watchdog must not stomp on
                // fresh state.
                if (myToken === _mockupCallToken) {
                  if (mockupStatus && !mockupStatus.querySelector(".fa-check-circle")) {
                    // Static string — no interpolation, no escape needed.
                    mockupStatus.innerHTML = '<span style="color:var(--accent-sun);font-size:12px;"><i class="fas fa-exclamation-triangle"></i> Mockup is taking longer than expected — try again.</span>';
                  }
                }
              }, MOCKUP_BUTTON_WATCHDOG_MS);
              /* eslint-disable-next-line no-undef */
              autoGenerateMockups(mockupVariant, productId, function(err) {
                // Drop late callbacks from prior clicks.
                if (myToken !== _mockupCallToken) return;
                if (_mockupWatchdog) { clearTimeout(_mockupWatchdog); _mockupWatchdog = null; }
                _setMockupBtnLoading(false);
                _unbusy();
                if (err) {
                  // Surface a short toast in addition to the mockupStatus
                  // bar so testers don't have to hunt for the error.
                  showToast("Mockup failed: " + (err.message || "unknown error"), "error");
                }
              });
            } else {
              // Guard failed — clear the disabled/busy state we set above, or
              // the button stays permanently dead with no explanation.
              _setMockupBtnLoading(false);
              _unbusy();
              showToast("Mockup generator unavailable — reload and try again.", "error");
              return;
            }
            showToast("Making a real product photo of your design…");
          }

          if (typeof _gatePrintQuality === "function") {
            _gatePrintQuality(function(ok) {
              if (!ok) { _unbusy(); return; }
              _proceedWithMockup();
            });
            return;  // wait for gate callback
          }
          _proceedWithMockup();
        }
      });
    }

    // ── Wavelength selection + instant Helioviewer preview ───────
    wlGrid.addEventListener("click", function(e) {
      var card = e.target.closest(".wl-card");
      if (!card) return;
      // Clear BOTH selection markers from every tile — the user is
      // committing a choice, so the suggester's orange ring should also
      // disappear (otherwise the clicked tile shows two stacked rings:
      // the inset is-suggested orange + the outer .selected glow).
      wlGrid.querySelectorAll(".wl-card").forEach(function(c) {
        c.classList.remove("selected");
        c.classList.remove("is-suggested");
      });
      card.classList.add("selected");
      // The user chose a wavelength themselves — stand down the auto-pick.
      if (typeof _cancelAutoSun === "function") _cancelAutoSun();
      // Latch so the suggester doesn't re-add an orange ring on the next
      // HEK refresh (e.g. when the date is auto-loaded after this click).
      _userTouchedWavelength = true;
      // Image-first funnel: a tile click IS the user picking their Sun
      // (vibe cards and the See-the-Sun auto-pick route through a
      // programmatic tile click too). The bootstrap default-image
      // preload does NOT click tiles — that's the discriminator that
      // keeps a pristine landing on step 1 instead of auto-advancing.
      state.userPickedImage = true;
      state.wavelength = parseInt(card.dataset.wl, 10);
      // User picked their own wavelength — landing default no longer
      // active, so product tiles stop using the pre-rendered Printify
      // mockups (which were rendered against the default image) and
      // fall back to live canvas mockups of the user's actual image.
      if (state.wavelength !== 193) state.isDefaultActive = false;
      // Persona-sweep finding: when the user picks a vibe card with a
      // preset wavelength (e.g. AR 2192 at 193 Å) and then picks a
      // DIFFERENT wavelength tile, state.activeVibeSlug stayed pointed
      // at the original vibe. The product-mockup tier swap and the
      // manifest preload then kept feeding the WRONG wavelength's
      // pre-rendered images. Clear the slug whenever the user moves
      // off the vibe's intended wavelength so the live pipeline takes
      // over cleanly.
      if (state.activeVibeSlug && _vibeManifest && _vibeManifest[state.activeVibeSlug]) {
        // Manifest schema uses `wavelength` (int). This read was `.wl` for a
        // while — always NaN, so the stale-slug clear below never fired.
        var _vibeWl = parseInt(_vibeManifest[state.activeVibeSlug].wavelength, 10);
        if (_vibeWl && _vibeWl !== state.wavelength) {
          state.activeVibeSlug = null;
        }
      }

      if (!dateInput.value) {
        showToast("Pick an image first.", "error");
        return;
      }
      // Date-range guard. The date picker advertises a min/max range
      // matching SDO/AIA data availability, but JS code (or paste, or
      // bad URL params) can set #solarDate to a value outside that
      // range. Without this guard the fetch pipeline spins forever on
      // "Generating RHE…" because the backend has no data to return.
      // Beta-tester crew filed: pasting 2099-12-31 → 21s of silent
      // spinner. Surface the range mismatch up front instead.
      var _dMin = dateInput.min, _dMax = dateInput.max, _dVal = dateInput.value;
      if ((_dMin && _dVal < _dMin) || (_dMax && _dVal > _dMax)) {
        showToast(
          "No SDO data for " + _dVal + ". Valid range: " + _dMin + " to " + _dMax + ".",
          "error"
        );
        return;
      }

      // A wavelength tile is a TUNING control, not a commit. Clicking one used
      // to run the whole pipeline and jump straight out of this step, which
      // made the fine-tune section impossible to actually fine-tune with — you
      // could never compare two wavelengths because the first click took you
      // away. Holding the step keeps the preview updating in place; the
      // "See this wavelength" button below is the only thing that moves on.
      // (_wlCommitting is set when the button drives this same handler
      // programmatically, which IS a commit.)
      if (!_wlCommitting) state.holdImageStep = true;

      // Request a scroll to the product section once it becomes visible.
      // Suppressed via state.suppressNextProductScroll (one-shot) when
      // the wavelength tile is being clicked programmatically by the
      // vibe-card flow — in that case we want the user to land on
      // section 1 (the HEK picker) NOT scrolled past it to the products.
      if (state.suppressNextProductScroll) {
        state.suppressNextProductScroll = false;
      } else {
        var productSectionEl = document.getElementById("productSection");
        if (productSectionEl && !productSectionEl.classList.contains("hidden")) {
          _scrollToEl(productSectionEl, "start");
        } else {
          state.scrollToProductsOnLoad = true;
        }
      }

      loadHelioviewerPreview(state.wavelength, dateInput.value);
    });

    // Explicit "See this wavelength" submit for the fine-tune section.
    // Re-fires the pipeline for the currently-selected wavelength by
    // routing through the wl-card click above (which owns date-range
    // guards, stale-slug clearing, and the forward scroll) — clicking the
    // already-selected card still regenerates, so this also re-submits the
    // same wavelength after a time change.
    // Set while the submit button drives the tile handler, so that handler can
    // tell a user tuning from an explicit commit.
    var _wlCommitting = false;
    function _selectedWlCard() {
      return wlGrid.querySelector(".wl-card.selected")
          || wlGrid.querySelector('.wl-card[data-wl="' + (state.wavelength || 193) + '"]')
          || wlGrid.querySelector(".wl-card");
    }
    var wlSubmitBtn = document.getElementById("wlSubmitBtn");
    if (wlSubmitBtn) {
      wlSubmitBtn.addEventListener("click", function () {
        var sel = _selectedWlCard();
        if (!sel) return;
        _wlCommitting = true;
        state.holdImageStep = false;   // this click is the transition
        try { sel.click(); } finally { _wlCommitting = false; }
      });
    }
    // Straight to the store: commit the chosen Sun but SKIP the editor. The
    // editor is a dense surface to be dropped into before you have decided you
    // want anything, so this is the "it already looks right" path — it goes to
    // the product picker, or straight to the variant/buy modal when a product
    // is already chosen.
    var wlSkipBtn = document.getElementById("wlSkipEditorBtn");
    if (wlSkipBtn) {
      wlSkipBtn.addEventListener("click", function () {
        var sel = _selectedWlCard();
        if (sel) {
          _wlCommitting = true;
          // Stay held: the image loads, but nothing auto-opens the editor.
          state.holdImageStep = true;
          try { sel.click(); } finally { _wlCommitting = false; }
        }
        var _prod = (typeof _currentSelectedProductObj === "function")
          ? _currentSelectedProductObj() : null;
        if (_prod && typeof showConfirmSelectModal === "function") {
          try { showConfirmSelectModal(_prod); return; } catch (_e) {}
        }
        if (typeof setStep === "function") setStep("product");
      });
    }

    /**
     * Load a Helioviewer image into the preview canvas when a tile is clicked.
     *
     * Strategy (fastest-first):
     *   1. Reuse the already-loaded thumbnail canvas from thumbCache (instant, no network).
     *      Apply RHEF from cache if toggled, or compute on demand.
     *   2. If thumbnail not yet cached, fetch via proxy at image_scale=12, size=256
     *      (same params that work for the thumbnail grid).
     *
     * In both cases the canvas is exported to a data-URL and installed as state.originalImage
     * so all editing tools work normally on it.
     */
    // ── Retry helper for transient network failures ──────────────
    function fetchWithRetry(url, options, maxRetries, retryDelay) {
      maxRetries = maxRetries || 3;
      retryDelay = retryDelay || 1000;

      function attemptFetch(remaining) {
        return fetch(url, options).catch(function(err) {
          if (remaining <= 0) throw err;
          return new Promise(function(resolve) {
            setTimeout(function() {
              resolve(attemptFetch(remaining - 1));
            }, retryDelay);
          });
        });
      }
      return attemptFetch(maxRetries);
    }

    // ── Selection token ─────────────────────────────────
    // Every render chain (preview → RHE prefetch → HQ) is async and can
    // outlive the selection that started it. On a slow link an earlier
    // wavelength's response could resolve LAST and paint the canvas —
    // beta tester picked 304 Å, got 131 Å. Each chain stamps the token it
    // started under; stale results are dropped instead of painted.
    // ponytail: one counter, not per-field identity — any selection change
    // (wavelength, date, time) goes through loadHelioviewerPreview.
    var _selToken = 0;
    function _selStale(tok) { return tok !== _selToken; }
    function _staleJob() { var e = new Error("superseded"); e._stale = true; return e; }

    // #statusMsg is display:none (dead channel: nobody ever saw anything
    // written there). Every preview-failure path now routes through here:
    // a real toast, plus a Retry button rendered INSIDE the stage itself,
    // and the stage falls back to its authored "empty" look instead of
    // sitting on a stale spinner forever.
    function _reportPreviewError(msg, dateVal) {
      console.warn("[preview]", msg);
      if (typeof showToast === "function") showToast(msg, "error");
      hideProgress();
      var stage = document.getElementById("imageStage");
      if (!stage) return;
      stage.classList.remove("loading");
      stage.classList.add("empty");
      var old = stage.querySelector(".stage-retry-btn");
      if (old) old.remove();
      var retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "edit-btn stage-retry-btn";
      retryBtn.style.cssText = "position:absolute;bottom:16px;left:50%;transform:translateX(-50%);z-index:6;";
      retryBtn.innerHTML = '<i class="fas fa-redo"></i> Retry';
      retryBtn.addEventListener("click", function() {
        retryBtn.remove();
        loadHelioviewerPreview(state.wavelength, dateVal);
      });
      stage.appendChild(retryBtn);
    }

    function loadHelioviewerPreview(wl, dateVal) {
      var tok = ++_selToken;
      // Supersede anything still in flight for the previous selection.
      state.rhefFetching = false;
      state.rhefFetchPromise = null;
      state.hqFetching = false;
      if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
      setStatus('<i class="fas fa-spinner fa-spin"></i> Loading ' + wl + ' Å preview…', true);
      setProgress(10);
      // Show a visible spinner overlay on the image stage so the
      // canvas doesn't look frozen between tile click and image
      // arrival. Cleared in _installPreviewImage and in the error
      // path below. Tester report: "the wavelength tile had to be
      // clicked a couple of times before the images populated."
      var _stage = document.getElementById("imageStage");
      if (_stage) {
        _stage.classList.add("loading");
        _stage.classList.remove("empty");
        var _staleRetry = _stage.querySelector(".stage-retry-btn");
        if (_staleRetry) _staleRetry.remove();
      }

      // Get raw canvas from thumbCache or fetch fresh
      var cached = thumbCache[String(wl)];
      if (cached && cached.canvas2048) {
        _startPreviewFromCanvas(cached.canvas2048, cached, wl, dateVal, tok);
      } else {
        // Fetch preview for main canvas via backend proxy (512px — fast & reliable from Helioviewer,
        // image_scale=12 → ~1.5 R☉ FOV). 2048px was unreliable; 512px is sufficient for editing.
        var isoDate = dateVal + "T" + _solarTimeValue() + ":00Z";
        var url = API_BASE + "/api/helioviewer_thumb?date=" +
          encodeURIComponent(isoDate) + "&wavelength=" + wl +
          "&image_scale=12&size=512";

        var img = new Image();
        img.onload = function() {
          if (_selStale(tok)) return;   // user moved on — don't paint
          var rawC = document.createElement("canvas");
          rawC.width = img.naturalWidth || 512;
          rawC.height = img.naturalHeight || 512;
          rawC.getContext("2d").drawImage(img, 0, 0);
          var entry = thumbCache[String(wl)] || { raw: null, rhef: null, canvas2048: null };
          entry.canvas2048 = rawC;
          thumbCache[String(wl)] = entry;
          _startPreviewFromCanvas(rawC, entry, wl, dateVal, tok);
        };
        img.onerror = function() {
          if (_selStale(tok)) return;
          // Image onerror doesn't expose the HTTP status, so re-query the same
          // URL via fetch() to distinguish upstream Helioviewer failures (502
          // from the backend proxy) from real user-network / backend-down
          // cases. Beta testers saw the generic message and assumed their
          // network was broken when it was actually Helioviewer upstream.
          fetch(url, { method: "GET", cache: "no-store" })
            .then(function(r) {
              var msg;
              if (r.status === 502 || r.status === 503 || r.status === 504) {
                msg = "Helioviewer's data service is temporarily unavailable. " +
                      "Try another wavelength, or retry in a minute.";
              } else if (!r.ok) {
                msg = "Preview failed (HTTP " + r.status + "). Try another date or wavelength.";
              } else {
                // Fetch says OK but <img> onerror fired — likely a decode issue.
                msg = "Preview failed — the image couldn't be decoded. Try another wavelength.";
              }
              showPreviewError(msg);
            })
            .catch(function() {
              // Fetch itself failed: the backend proxy isn't reachable at all.
              showPreviewError(
                "Can't reach the backend right now. Check your connection, or " +
                "wait for the server to finish waking up."
              );
            });
        };
        function showPreviewError(msg) {
          _reportPreviewError(msg, dateVal);
        }
        // NEEDS-FIX (workflow wx5fi2brl, helioviewer-client-timeout):
        // browsers will sit on a stalled Image() for up to ~60s before
        // firing onerror, leaving the user staring at a spinner. Hard
        // cap at 20s and fire onerror so the user gets the inline
        // retry button quickly.
        var _hvImgTimeout = setTimeout(function () {
          try { img.src = ""; } catch (_e) {}
          if (typeof img.onerror === "function") img.onerror();
        }, 20000);
        var _origImgLoad = img.onload;
        img.onload = function () {
          clearTimeout(_hvImgTimeout);
          if (_origImgLoad) return _origImgLoad.apply(this, arguments);
        };
        var _origImgErr = img.onerror;
        img.onerror = function () {
          clearTimeout(_hvImgTimeout);
          if (_origImgErr) return _origImgErr.apply(this, arguments);
        };
        img.src = url;
      }
    }

    /**
     * Install the raw high-res image in the editor immediately (no RHE on load).
     * Science-image request is fired in the background to warm the cache.
     */
    function _startPreviewFromCanvas(rawCanvas, cacheEntry, wl, dateVal, tok) {
      if (tok == null) tok = _selToken;
      var dataUrl;
      try {
        dataUrl = rawCanvas.toDataURL("image/png");
      } catch(e) {
        _reportPreviewError("Preview failed — canvas read error: " + e.message, dateVal);
        return;
      }
      var rawImg = new Image();
      rawImg.onload = function() {
        if (_selStale(tok)) return;
        try {
          _installPreviewImage(rawImg, wl, dateVal, tok);
        } catch(e) {
          console.error("[preview] _installPreviewImage threw:", e);
          _reportPreviewError("Preview install failed: " + e.message, dateVal);
        }
      };
      rawImg.onerror = function() {
        _reportPreviewError("Preview failed — could not decode image.", dateVal);
      };
      rawImg.src = dataUrl;
    }

    /**
     * Install a loaded Image object as the working preview, reset editing state,
     * and reveal the edit / product sections. Called both from Helioviewer click
     * and (legacy path) from the NASA preview flow.
     */
    // MH-19: facts for the observation card and the canvas's accessible name.
    // The time is the one the visitor requested (_solarTimeValue), not the
    // FITS DATE-OBS, which the client does not have; the card says so.
    var _obsFacts = null;
    var _obsUtc = null;
    // The FITS DATE-OBS the preview endpoint reports (null when unknown).
    function _noteObsUtc(data) {
      _obsUtc = (data && typeof data.obs_time_utc === "string") ? data.obs_time_utc : null;
    }
    // A small on-image notice for "what you see is not what you picked":
    // Enhanced still rendering or unavailable, or an example Sun from another
    // date. text falsy removes it. inline: a line below the image instead of
    // a badge over it.
    function _lookNotice(container, kind, text, inline) {
      if (!container) return;
      var el = null;
      for (var i = 0; i < container.children.length; i++) {
        if (container.children[i].getAttribute("data-look-notice") === kind) { el = container.children[i]; break; }
      }
      if (!text) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement("div");
        el.className = "look-notice" + (inline ? " look-notice--inline" : "");
        el.setAttribute("data-look-notice", kind);
        el.setAttribute("role", "status");
        container.appendChild(el);
      }
      if (el.textContent !== text) el.textContent = text;
    }
    // Editor canvas: Enhanced picked but the Enhanced image is not what is
    // drawn. Uses the image _renderCanvasInner last drew, so the caption and
    // badge describe the pixels, not the selection.
    function _syncEnhancedNotice() {
      var f = state.editorFilter;
      var want = (f === "rhef" || f === "hq_rhef");
      var text = null;
      if (want && !state._drawnEnhanced) {
        text = state.rhefFetching
          ? "Showing Original while Enhanced renders"
          : "Enhanced isn't ready for this date. Showing Original.";
      }
      // imageStage is the canvas; in single-preview mode (the default) the
      // visible image is the product preview, so badge that too.
      _lookNotice(document.getElementById("imageStage"), "enhanced", text);
      _lookNotice(document.querySelector("#selectedProductPreview .preview-mockup"), "enhanced", text);
    }
    function _syncObservationCard() {
      if (!_obsFacts) return;
      var _look = state.editorFilter;
      if ((_look === "rhef" || _look === "hq_rhef") && !state._drawnEnhanced) _look = "raw";
      var f = { wavelength: _obsFacts.wavelength, date: _obsFacts.date,
                time: _solarTimeValue(), look: _look, observed: _obsUtc };
      try {
        renderObservationCard(document.getElementById("observationCard"), f);
        if (solarCanvas) solarCanvas.setAttribute("aria-label", canvasLabel(f));
      } catch (_eObs) {}
    }
    function _installPreviewImage(img, wl, dateVal, tok) {
      if (tok == null) tok = _selToken;
      state.originalImage = img;
      // The confirm-bridge summary chip ("304 Å · 2026-08-09") is a live
      // status, not a one-time freeze-frame — if it's showing (the visitor
      // used its pencil icon to reopen the wavelength picker) it must track
      // whatever they pick next, or it lies about what the grid below it
      // is actually showing.
      var _chip = document.getElementById("sunSummaryChip");
      if (_chip && !_chip.hidden) {
        var _chM = document.getElementById("chipMeta");
        var _chT = document.getElementById("chipThumb");
        if (_chM) _chM.textContent = wl + " Å · " + dateVal;
        if (_chT) _chT.src = _handoffThumbUrl(dateVal, _solarTimeValue(), wl, 96);
      }
      // Set accessible alt text for the preview image
      var altText = "Solar image from " + dateVal + ", " + wl + " Angstrom wavelength";
      if (solarImg) solarImg.alt = altText;
      if (solarCanvas) solarCanvas.setAttribute("aria-label", altText);
      _obsFacts = { wavelength: wl, date: dateVal };
      // Image is in — drop the "loading" spinner overlay.
      var _stage = document.getElementById("imageStage");
      if (_stage) _stage.classList.remove("loading");
      // The emotional peak of the funnel: this is the instant the visitor
      // first sees THEIR Sun. Still, surge, still. Purely decorative and fully
      // guarded, so it can never affect the image pipeline.
      try { sunSurge(_stage); } catch (_eSurge) {}
      state.panX = img.naturalWidth / 2;
      state.panY = img.naturalHeight / 2;
      state.rhefImage = null;
      state.rawBackendImage = null;
      // Original (paints from the fast jpg fallback, sharpens to FITS) unless
      // the visitor already chose a look on the handoff bridge.
      state.editorFilter = state.handoffLook || "raw";
      _syncObservationCard();
      // Vibe-card entry detection. The vibe's Raw/RHEF/HQ files are
      // pre-warmed on disk and already loading (or cached) via
      // _preloadVibeTiersIntoState in _activateVibe — for that flow we
      // re-install them after the reset below and promote straight to
      // the best ready tier instead of running the staged forced cycle.
      // Guard on date+wavelength matching the manifest entry: a stale
      // activeVibeSlug (user re-dated after visiting a vibe) must NOT
      // pull the old vibe's images under a different day's preview.
      var _vibeEntryRec = (state.activeVibeSlug && state.activeVibeSlug !== "birthday" &&
                           _vibeManifest && _vibeManifest[state.activeVibeSlug]) || null;
      var _vibeEntry = !!(_vibeEntryRec &&
                          String(_vibeEntryRec.date) === String(dateVal) &&
                          parseInt(_vibeEntryRec.wavelength, 10) === parseInt(wl, 10));
      // Arm the forced quality cycle NOW (it's fully started at the end of this
      // function). This defers any HQ auto-apply that fires during install
      // (e.g. the page-load default-HQ prime, or a cached-HQ upgrade) so the
      // staged Preview → Original → Filtered pass isn't pre-empted.
      // Vibe entries skip the cycle entirely, so leave auto-advance free.
      state._forcedCycleActive = !_vibeEntry;
      state.rotation = 0;
      state.flipH = false;
      state.flipV = false;
      state.inverted = false;
      state.brightness = 0;
      state.contrast = 0;
      state.saturation = 100;
      state.hue = 0;
      state.vignette = 24;
      state.vignetteWidth = 0;
      state.vignetteFade = "black";
      state.vignetteFadeColor = "#000000";
      state.cropEdgeFeatherX = 0;
      state.cropEdgeFeatherY = 0;
      state.textOverlay = null;
      state.textMode = false;
      state.mockups = {};
      state.mockupsRaw = {};
      state.mockupsFiltered = {};
      state.mockupSlideIndex = {};
      state.uploadedPrintifyId = null;
      state.uploadedPrintifyIdRaw = null;
      state.uploadedPrintifyIdFiltered = null;
      // The variant picker's OWN upload cache (_ensurePrintifyUploadId),
      // keyed by product+tier only — it has no idea the Sun underneath
      // just changed. Without this, re-picking a wavelength or date via
      // the edit pill and reopening a variant picker kept showing the
      // PREVIOUS Sun's upload for that product+tier forever, since the
      // cache key never changed (Gilly, 2026-08-18: "the filter selection
      // isn't always being applied when I go back and change it" — really
      // any Sun change, filter included, silently went stale here).
      if (typeof _pickerUploadIds === "object" && _pickerUploadIds) {
        for (var _pukKey in _pickerUploadIds) delete _pickerUploadIds[_pukKey];
      }
      state.aspectFlippedByProduct = {};
      state.hqReady = false;
      state.hqImageUrl = null;
      state.hqTaskId = null;
      state.hqFilterImage = null;
      // A dimensional master belongs to ONE identity. Left standing across a
      // date or wavelength change it would keep painting every tier, so a
      // visitor who then ordered a flat print would get the previous 3D frame
      // on it. Clearing here also puts the tier switcher back.
      if (state.isDimensional) {
        state.isDimensional = false;
        state.dimensionalImageUrl = null;
        var _ft = document.getElementById("editorFilterToggle");
        if (_ft) _ft.hidden = false;
      }
      state.hqFormat = null;
      state.hqFetching = false;
      state.jpgImage = null;
      state.rhefFetching = false; if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
      state.rhefFetchPromise = null;
      state.transitionInProgress = false;

      // Reset filter toggle UI to JPG
      _syncFilterToggleUI("raw");
      // Repaint the editor's quality timeline so the previous image's
      // LOCKED/HQ-READY state can't leak into the freshly-installed
      // preview. Without this the timeline kept the previous vibe's
      // "HQ ready" marker even though state.hqFilterImage was just
      // cleared above.
      try { if (typeof updateFilterTimelineUI === "function") updateFilterTimelineUI(); } catch (_e) {}
      // Click-confirmation latch from _activateVibe — the source image
      // landed, drop the dimmed/spinner state on every vibe card.
      try {
        document.querySelectorAll('.vibe-card.is-loading').forEach(function (c) {
          c.classList.remove('is-loading');
        });
      } catch (_e) {}

      // Vibe entry: the reset above just cleared the tier images that
      // _preloadVibeTiersIntoState installed at click time. Re-install
      // them — cached tiers restore synchronously (timeline flips to
      // ready immediately), in-flight ones re-assign on load. This also
      // re-promotes the 3000² RHEF as the HQ tier, so all four quality
      // steps unlock without a backend round-trip.
      if (_vibeEntry) {
        _preloadVibeTiersIntoState(state.activeVibeSlug);
      }

      // Restore from cache if this wavelength was already fetched this session.
      // Otherwise fire off a background RHE prefetch so the science data has a
      // head-start while the user browses products and edits.  The prefetch does
      // NOT switch the active filter — the user stays on JPG until they choose to toggle.
      // Skipped on vibe entry: the manifest files ARE the science data —
      // re-fetching from the backend wastes bandwidth, and the wl-keyed
      // thumbCache could even restore a DIFFERENT date's tiers.
      if (!_vibeEntry && API_BASE && dateVal && wl) {
        var cachedEntry = thumbCache[String(wl)];
        if (cachedEntry && cachedEntry.rhef) {
          state.rhefImage = cachedEntry.rhef;
          state.rawBackendImage = cachedEntry.rawBackend || null;
          state.jpgImage = cachedEntry.jpg || null;
          // HQ is NOT auto-started here. It used to fire on every editor
          // entry, which is what put a "HQ RENDER ~2M 00S" countdown in front
          // of a user who only wanted to look at their Sun. It is now
          // on-demand: clicking the "HQ Filtered" tier starts it (see the
          // hq_rhef branch in the filter-step handler).
          //
          // This does not touch print quality. Checkout resolves its own
          // print source via _ensureIntegratedHqUrl(), which is separately
          // pre-warmed fire-and-forget by _prewarmIntegratedHq() on editor
          // entry — so the 4K render still happens off the interactive path
          // and is cached by the time the user reaches checkout.
        } else {
          // Background prefetch — warm the backend cache without blocking the UI.
          // Store results so the filter toggle can use them instantly later.
          (function prefetchRHE() {
            state.rhefFetching = true;
            if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
            updateFilterStatusLine("Prefetching science data\u2026", "loading");
            state.rhefFetchPromise = fetchBackendRHEPreview(dateVal, wl, function(pct, msg, optData) {
              if (_selStale(tok)) return;
              updateFilterStatusLine(msg || "Generating preview\u2026", "loading");
              if (optData && optData.preview_jpg_url) {
                var jpgUrl = (String(optData.preview_jpg_url).indexOf("http") === 0) ? optData.preview_jpg_url : (API_BASE + optData.preview_jpg_url);
                var jpgImg = new Image();
                jpgImg.crossOrigin = "anonymous";
                jpgImg.onload = function() {
                  if (_selStale(tok)) return;
                  state.jpgImage = jpgImg;
                  if (state.editorFilter === "raw") renderCanvas();
                  if (typeof maybeAutoAdvanceFilter === "function") maybeAutoAdvanceFilter();
                };
                jpgImg.src = jpgUrl;
              }
            }).then(function(ob) {
              if (_selStale(tok)) return;   // stale wavelength — drop the result
              state.rhefImage = ob.filteredImg;
              state.rawBackendImage = ob.rawImg || null;
              state.jpgImage = ob.jpgImg || null;
              state.rhefFetching = false; if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
              state.rhefFetchPromise = null;
              var entry = thumbCache[String(wl)] || {};
              entry.rhef = state.rhefImage; entry.rawBackend = state.rawBackendImage; entry.jpg = state.jpgImage;
              thumbCache[String(wl)] = entry;
              updateFilterStatusLine("Science data ready!", "ready");
              // Tiers just landed. The forced quality cycle (started on editor
              // entry) stages Preview → Original → Filtered as each becomes
              // ready — don't jump straight to Filtered here; just repaint. If
              // the cycle window already closed (very slow prefetch),
              // maybeAutoAdvanceFilter below promotes to the best ready tier.
              renderCanvas();
              if (typeof maybeAutoAdvanceFilter === "function") maybeAutoAdvanceFilter();
              // Deliberately NOT starting HQ here — see the note at the
              // cached-tier branch above. Filtered is the interactive
              // destination; HQ is on-demand, and the print render is
              // pre-warmed separately by _prewarmIntegratedHq().
            }).catch(function(err) {
              console.warn("[Prefetch] RHE prefetch failed (non-blocking):", err);
              if (_selStale(tok)) return;
              state.rhefFetching = false; if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
              state.rhefFetchPromise = null;
              // Never leave the cheaper tiers spinning: whatever already
              // landed (JPG/Raw) stays usable, and the timeline drops back
              // to a clickable state so the user can retry a tier.
              if (typeof updateFilterTimelineUI === "function") updateFilterTimelineUI();
              showToast("Couldn't load the sharper version: " + ((err && err.message) || err) + " — tap a quality step to try again.", "error");
              updateFilterStatusLine("", "");
            });
          })();
        }
      }

      if (typeof updateSendToPrintifyButton === "function") updateSendToPrintifyButton();

      // Reset slider UI
      $("#brightnessSlider").value = 0;
      $("#contrastSlider").value = 0;
      $("#saturationSlider").value = 100;
      $("#vignetteSlider").value = 100 - 24;
      $("#vigWidthSlider").value = 0;
      $("#brightnessVal").textContent = "0";
      $("#contrastVal").textContent = "0";
      $("#saturationVal").textContent = "100";
      $("#vignetteVal").textContent = "24";
      $("#vigWidthVal").textContent = "0";
      if ($("#cropSlider")) { $("#cropSlider").value = 100; $("#cropVal").textContent = "100%"; }
      state.cropZoom = 100;
      // panX/panY already set to image center (naturalWidth/2, naturalHeight/2) above — don't reset to 0.
      if (solarCanvas) applyCanvasView();
      if ($("#textToolPanel")) $("#textToolPanel").classList.add("hidden");
      var textToolBtn = document.querySelector('[data-tool="text"]');
      if (textToolBtn) textToolBtn.classList.remove("active");
      if (solarCanvas) solarCanvas.classList.remove("text-dragging");
      if ($("#mockupStatus")) $("#mockupStatus").innerHTML = "";

      renderCanvas();
      setProgress(100);
      setStatus('<i class="fas fa-check-circle" style="color:#3ddc84;"></i> ' + wl + ' Å loaded' +
        ((state.selectedProduct && !state.holdImageStep) ? ' — opening the editor.' : '.'));
      // Only the landing's silent default-image preload skips this:
      // state.userPickedImage is the same discriminator the step-advance
      // logic above already uses to tell that apart from a real pick.
      if (state.userPickedImage) showToast(wl + " Å loaded!");

      imageStage.classList.remove("empty");
      productSection.classList.remove("hidden");
      renderProducts();
      if (typeof updateSendToPrintifyButton === "function") updateSendToPrintifyButton();

      // Step machine: image just landed, route the next step. If a
      // product is already locked in (the new product-first flow:
      // commitProductChoice ran earlier, so state.selectedProduct is
      // set), advance to step "editor". Otherwise the user is on the
      // legacy path (image first, product second) — stay on step
      // "image" so they can pick a product without auto-jumping.
      if (state.selectedProduct && !state.holdImageStep) {
        // Product-first funnel: about to jump straight to the editor.
        // commitImageChoice itself asks the look question first if it
        // hasn't been answered yet — same guard covers every entry path
        // to the editor, not just this one.
        commitImageChoice();
      } else if (state.selectedProduct) {
        // holdImageStep: the user explicitly returned to this step to
        // browse (beta report: tile clicks yanked them straight back
        // to the editor before they could look around). Update in
        // place; the breadcrumb's "Continue to editor" pill and the
        // product buttons are the explicit ways forward.
        if (typeof _renderBreadcrumb === "function") {
          try { _renderBreadcrumb(); } catch (_e) {}
        }
      } else if (!state.holdImageStep && state.currentStep === "image" && state.userPickedImage) {
        // Image-first flow (2026-08-09 reorder): the user picked their
        // Sun and no product is selected — advance to the product step
        // so the funnel reads date → image → product → size. Gated on
        // userPickedImage: the landing's silent default-image preload
        // must NOT advance a pristine visitor past step 1.
        state.scrollToProductsOnLoad = false;
        // Ask the look question here too — this is the same commit
        // chokepoint for a plain wavelength-tile pick AND for the edit-pill
        // re-pick flow (_editHandoffSun reopens this same wl grid), so
        // routing both through _showHandoffConfirm is what makes the look
        // choice "relitigated only when the wavelength/time is reselected"
        // (Gilly, 2026-08-17) fall out for free, with no separate tracking.
        if (typeof _showHandoffConfirm === "function") {
          _showHandoffConfirm(dateVal, _solarTimeValue(), wl);
        } else if (typeof setStep === "function") {
          setStep("product");
        }
      } else {
        if (state.scrollToProductsOnLoad) {
          state.scrollToProductsOnLoad = false;
          // deep-linked from the 3D gallery: land on the matching category
          // group. _landOnCategory waits for the group to actually contain
          // cards, so this no longer races renderProducts.
          if (!_landOnCategory()) _scrollToEl(productSection, "start");
        }
        // No step hop here. The 2026-08-10 cart QA fix used to force
        // "product" → "image" at this point, back when the funnel was
        // product-first; under the 2026-08-09 image-first reorder that
        // hop runs BACKWARD (image precedes product now), so it would
        // bounce a user who reached step "product" back to step 1.
        // The same bug it guarded — the landing's silent default-image
        // preload must not advance a pristine visitor past step 1 — is
        // covered upstream by the `state.userPickedImage` gate on the
        // image→product branch above.
        if (typeof _renderBreadcrumb === "function") _renderBreadcrumb();
      }
      updateProductSectionHeader();

      // Force the staged quality cycle on editor entry: Preview → (settle) →
      // Original → (delay) → Filtered, so every tier renders and syncs its
      // product mockups by force (each stage waits for its tier to be ready).
      // Vibe entry instead jumps straight to the best ready tier — all four
      // images are pre-warmed, so the editor should open with the top tier
      // selected and every quality step already unlocked. Tiers still in
      // flight promote on arrival via _onTierReady → maybeAutoAdvanceFilter.
      if (_vibeEntry) {
        state._userFilterPick = null;   // fresh image → clear any prior manual pin
        if (typeof maybeAutoAdvanceFilter === "function") maybeAutoAdvanceFilter();
      } else if (typeof _runForcedQualityCycle === "function") {
        _runForcedQualityCycle();
      }

      setTimeout(hideProgress, 1200);
    }

    // ── Wavelength thumbnail previews via Helioviewer (proxied + client RHE) ──
    var HELIO_SOURCE_IDS = { 94: 8, 131: 9, 171: 10, 193: 11, 211: 12, 304: 13, 335: 14, 1600: 15, 1700: 16 };
    var lastThumbDate = "";
    var thumbCache = {};  // { "wl": { raw: <canvas>, canvas2048: <canvas>, rhef: <Image> } } — tiles show raw
    // Tiles emit 6+ log lines per wavelength per date (10 wavelengths, 2–3 retries
    // each) which drowns out real errors in the console. Gate them behind a URL
    // flag — `?debug=tiles` or `?debug=1` turns them back on for diagnosis.
    var DEBUG_TILES = /(?:^|[?&])debug=(tiles|1|all)(?:&|$)/.test(location.search);
    function tileLog() {
      if (!DEBUG_TILES) return;
      console.log.apply(console, ["[tiles]"].concat(Array.prototype.slice.call(arguments)));
    }

    /** Clone a canvas element */
    function cloneCanvas(src) {
      var c = document.createElement("canvas");
      c.width = src.width;
      c.height = src.height;
      c.getContext("2d").drawImage(src, 0, 0);
      return c;
    }

    /** Tiles always show unfiltered (raw) thumbnails. */
    function showThumbFilter() {
      document.querySelectorAll(".wl-thumb").forEach(function(div) {
        var wl = div.dataset.wl;
        var entry = thumbCache[wl];
        if (!entry || !entry.raw) return;
        div.innerHTML = "";
        div.appendChild(cloneCanvas(entry.raw));
        div.classList.add("loaded");
      });
    }

    // ── Show/hide wavelength grid based on whether a date is set ──
    function updateWavelengthSectionDateState() {
      if (!wlGrid || !dateInput) return;
      var wlSubmit = document.getElementById("wlSubmitBtn");
      var wlSkip = document.getElementById("wlSkipEditorBtn");
      if (dateInput.value && String(dateInput.value).trim()) {
        wlGrid.classList.remove("hidden");
        if (wlSubmit) wlSubmit.classList.remove("hidden");
        if (wlSkip) wlSkip.classList.remove("hidden");
      } else {
        wlGrid.classList.add("hidden");
        if (wlSubmit) wlSubmit.classList.add("hidden");
        if (wlSkip) wlSkip.classList.add("hidden");
      }
    }

    // Wavelength tiles: only archive dates have pre-rendered Enhanced thumbs;
    // every other date shows Original tiles even with Enhanced selected.
    function _syncTileNotice() {
      if (!wlGrid || !wlGrid.parentElement) return;
      var d = dateInput && dateInput.value;
      var show = false;
      if (state.vibeMasterTier === "rhef" && d) {
        show = !Object.keys(_wlThumbCacheIndex).some(function (k) { return k.indexOf("rhef/" + d + "/") === 0; });
      }
      var el = document.getElementById("lookTileNotice");
      if (!show) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement("div");
        el.id = "lookTileNotice";
        el.className = "look-notice look-notice--inline";
        el.setAttribute("role", "status");
        el.textContent = "Tiles show Original. Enhanced appears after you pick a color.";
        wlGrid.insertAdjacentElement("afterend", el);
      }
    }

    function loadWavelengthThumbnails() {
      try { _syncTileNotice(); } catch (_eTn) {}
      updateWavelengthSectionDateState();
      var dateVal = (dateInput && dateInput.value) ? String(dateInput.value).trim() : "";
      // No fallback: tiles only load after the user explicitly picks a date.
      var thumbDivs = document.querySelectorAll(".wl-thumb");
      var thumbCount = thumbDivs ? thumbDivs.length : 0;
      // Cache key now includes the time so changing the time-of-day
      // re-fetches the wavelength tiles (otherwise we'd serve thumbs
      // that are stuck at noon while the editor panes refresh to the
      // new time).
      var thumbCacheKey = dateVal + "T" + _solarTimeValue();
      var alreadyLoadedThisDate = thumbCacheKey === lastThumbDate && Object.keys(thumbCache).length > 0;
      tileLog("loadWavelengthThumbnails", { dateVal: dateVal, lastThumbDate: lastThumbDate, thumbCount: thumbCount, alreadyLoadedThisDate: alreadyLoadedThisDate });
      if (!dateVal || alreadyLoadedThisDate) return;
      lastThumbDate = thumbCacheKey;
      thumbCache = {};  // clear cache for new date/time

      var isoDate = dateVal + "T" + _solarTimeValue() + ":00Z";

      thumbDivs.forEach(function(div) {
        var wl = parseInt(div.dataset.wl, 10);
        if (!HELIO_SOURCE_IDS[wl]) return;

        div.innerHTML = '<div class="wl-thumb-spinner"></div>';
        div.classList.remove("loaded");

        // Tile thumbnails must use the backend proxy (same-origin) — the
        // earlier direct-to-Helioviewer URL fails on browsers behind
        // corporate web filters that block outbound to public APIs, leaving
        // the wavelength picker visually empty even when the rest of the
        // app (which already routes through the proxy) loads fine. The
        // backend's helioviewer_thumb endpoint already handles network
        // resilience (direct → env-proxy fallback) and caches responses.
        var directUrl = "https://api.helioviewer.org/v2/takeScreenshot/?" +
          "date=" + encodeURIComponent(isoDate) +
          "&imageScale=11.7&layers=[SDO,AIA,AIA," + wl + ",1,100]" +
          "&x0=0&y0=0&width=256&height=256&display=true&watermark=false";
        // Vibe-cache shortcut: if this (date, time, wl) was pre-warmed
        // for one of the 5 vibe cards (5 × 3 events × 9 wavelengths =
        // 135 cached JPGs on /var/data), serve straight from disk and
        // skip the Helioviewer round-trip. Falls through to the proxy
        // for any combo that isn't in the manifest.
        var cachedThumbUrl = (typeof _cachedWavelengthThumb === "function")
          ? _cachedWavelengthThumb(dateVal, _solarTimeValue(), wl) : null;
        var proxyUrl256 = cachedThumbUrl || (API_BASE
          ? API_BASE + "/api/helioviewer_thumb?date=" +
              encodeURIComponent(isoDate) + "&wavelength=" + wl + "&image_scale=12&size=256"
          : null);

        var tileImg = document.createElement("img");
        tileImg.alt = wl + " Å";
        tileImg.style.width = "100%";
        tileImg.style.height = "100%";
        tileImg.style.objectFit = "cover";
        tileImg.style.borderRadius = "50%";
        tileImg.onload = function() {
          thumbCache[wl] = { raw: null, canvas2048: null, rhef: null };
          div.classList.add("loaded");
          tileLog("loaded", wl);
          // Custom-date tiles stay on the raw Helioviewer thumbnail even when
          // the master toggle is "Filtered". The old client-side RHEF
          // approximation (per-radial-bin percentile stretch) looked bad on
          // real data — banded, blown-out corona — so it was removed. Only
          // the vibe dates, which have genuine pre-warmed RHEF thumbnails
          // (served directly via cachedThumbUrl above), show a filtered tile.
          // Warm the 512px canvas cache for editor preview. Goes through the
          // same proxy so it's reliable behind corp filters.
          if (API_BASE) {
            var canvasUrl = API_BASE + "/api/helioviewer_thumb?date=" +
              encodeURIComponent(isoDate) + "&wavelength=" + wl + "&image_scale=12&size=512";
            var proxyImg = new Image();
            proxyImg.onload = function() {
              try {
                var c = document.createElement("canvas");
                c.width  = proxyImg.naturalWidth  || 512;
                c.height = proxyImg.naturalHeight || 512;
                c.getContext("2d").drawImage(proxyImg, 0, 0);
                if (thumbCache[String(wl)]) thumbCache[String(wl)].canvas2048 = c;
                tileLog("proxy canvas cached for", wl);
              } catch(e) {
                tileLog("proxy canvas draw error for", wl, e);
              }
            };
            proxyImg.onerror = function() {
              tileLog("proxy canvas fetch failed for", wl);
            };
            proxyImg.src = canvasUrl;
          }
        };
        // If the proxy is unreachable for any reason (backend down, CORS),
        // fall back to a direct Helioviewer fetch — better to occasionally
        // succeed than always-empty tiles.
        var triedFallback = false;
        tileImg.onerror = function() {
          if (!triedFallback && proxyUrl256 && tileImg.src !== directUrl) {
            triedFallback = true;
            tileLog("tile proxy failed, falling back to direct for", wl);
            tileImg.src = directUrl;
            return;
          }
          div.innerHTML = "";
          tileLog("error", wl);
        };
        div.innerHTML = "";
        div.appendChild(tileImg);
        tileImg.src = proxyUrl256 || directUrl;
      });
    }

    /**
     * Load RHE image from backend (FITS→RHEF PNG). Returns a Promise that resolves with an Image
     * or rejects. Uses POST /api/generate_preview; if 202, polls for the preview URL until ready.
     * onProgress(pct, message) is optional and called during request/poll/load.
     */
    // Helper: stash the latest server-reported queue depth so the
    // loading-indicator chip can surface it (Queued · N ahead) when
    // multiple users are pushing the heavy-render slot at once.
    function _recordQueueDepth(data) {
      if (!data || typeof data.queue_depth !== "number") return;
      state._hqQueueDepth = data.queue_depth;
      if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
    }

    // MH-12: one automatic retry when the first try met a sleeping origin
    // (network error, or a gateway 502/503/504 that is not the app's JSON;
    // see api/waking.js). The retry goes back through the same kickoff and
    // poll path once /api/health answers; the server dedupes the render
    // (_preview_in_progress in main.py), so it cannot double-submit.
    function fetchBackendRHEPreview(dateStr, wavelength, onProgress) {
      var retried = false;
      function done() { if (retried) _wakingRetryEnd(); _wakingEnd(); }
      _wakingBegin();
      return retryOnceAfterWake(function () {
        return _fetchBackendRHEPreviewOnce(dateStr, wavelength, onProgress);
      }, _afterBackendAwake, function () {
        retried = true;
        _wakingRetryBegin();
        if (onProgress) onProgress(10, "The server was asleep; trying once more\u2026");
      }).then(function (v) { done(); return v; },
              function (e) { done(); throw e; });
    }

    function _fetchBackendRHEPreviewOnce(dateStr, wavelength, onProgress) {
      dateStr = (dateStr || "").trim();
      if (!dateStr || !wavelength) return Promise.reject(new Error("Missing date or wavelength"));
      if (onProgress) onProgress(10, "Requesting the sharper version…");
      var timeStr = _solarTimeValue();
      // Kickoff POST is time-boxed: on flaky wifi a bare fetch() can hang
      // indefinitely, which left every quality tier spinning with no error
      // and no retry (the poll loop below already had its own timeouts).
      return fetchWithTimeout(API_BASE + "/api/generate_preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: dateStr, time: timeStr, wavelength: wavelength, mission: "SDO" })
      }, 30000).then(function(res) {
          var gw = gatewayError(res.status, res.headers.get("content-type"));
          if (gw) throw gw;
          return res.json().then(function(data) { return { status: res.status, data: data }; });
        })
        .then(function(result) {
          _recordQueueDepth(result.data);
          if (result.data.preview_url) _noteObsUtc(result.data);
          if (result.data.preview_url) {
            if (onProgress) onProgress(85, "Loading preview images…");
            var rawUrl = result.data.preview_raw_url ? API_BASE + result.data.preview_raw_url : null;
            var jpgUrl = result.data.preview_jpg_url ? API_BASE + result.data.preview_jpg_url : null;
            return { filteredUrl: API_BASE + result.data.preview_url, rawUrl: rawUrl, jpgUrl: jpgUrl };
          }
          if (result.status === 202 || (result.status === 200 && result.data.status === "rhef_generating")) {
            if (result.data.status === "rhef_generating" && result.data.preview_jpg_url && onProgress) {
              onProgress(40, "JPG ready; generating RHE…", { preview_jpg_url: result.data.preview_jpg_url });
            }
            return new Promise(function(resolve, reject) {
              var attempts = 0;
              // `maxAttempts` now only scales the progress bar (the
              // 20→70% band). Termination is wall-clock based — see
              // POLL_DEADLINE_MS below. (Tom QA round-2: the old
              // attempt-count cap claimed "2 minutes" but on a slow
              // link, where each attempt could burn the full 15s
              // per-request timeout + 1.5s gap, 60 attempts was up to
              // ~16 min of real time. The reject text lied. We now cap
              // by elapsed wall-clock and report the true elapsed.)
              var maxAttempts = 60;
              var POLL_PER_REQUEST_TIMEOUT_MS = 15000;
              var POLL_DEADLINE_MS = 4 * 60 * 1000; // honest hard cap
              var pollStart = Date.now();
              function _pollElapsedMs() { return Date.now() - pollStart; }
              function _pollTimedOut() { return _pollElapsedMs() >= POLL_DEADLINE_MS; }
              function _pollTimeoutError() {
                var mins = Math.max(1, Math.round(_pollElapsedMs() / 60000));
                return new Error(
                  "The sharper version timed out after about " + mins + " minute" +
                  (mins === 1 ? "" : "s") +
                  ". The science data is slow to retrieve right now — try again, " +
                  "or pick a nearby date or time."
                );
              }
              function poll() {
                if (onProgress) onProgress(20 + Math.min(50, (attempts / maxAttempts) * 50), "Sharpening the telescope image…");
                // Each poll attempt gets its own AbortController so a
                // slow-network hang (3G, hotel wifi) can't pause the
                // polling loop forever — a QA tester flagged that
                // refresh-mid-RHEF + slow link left the user staring
                // at "Generating preview…" indefinitely with no retry.
                // If a single attempt times out, we count it as an
                // attempt and schedule the next one.
                var abortCtrl = new AbortController();
                var perReqTimer = setTimeout(function() { abortCtrl.abort(); }, POLL_PER_REQUEST_TIMEOUT_MS);
                fetch(API_BASE + "/api/generate_preview", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ date: dateStr, time: timeStr, wavelength: wavelength, mission: "SDO" }),
                  signal: abortCtrl.signal
                }).then(function(r) {
                    clearTimeout(perReqTimer);
                    var gw = gatewayError(r.status, r.headers.get("content-type"));
                    if (gw) throw gw;
                    return r.json().then(function(d) { return { status: r.status, data: d }; });
                  })
                  .then(function(pollResult) {
                    var d = pollResult.data;
                    _recordQueueDepth(d);
                    if (d.preview_url) _noteObsUtc(d);
                    if (d.preview_url) {
                      if (onProgress) onProgress(85, "Loading preview images…");
                      var rawU = d.preview_raw_url ? API_BASE + d.preview_raw_url : null;
                      var jpgU = d.preview_jpg_url ? API_BASE + d.preview_jpg_url : null;
                      resolve({ filteredUrl: API_BASE + d.preview_url, rawUrl: rawU, jpgUrl: jpgU });
                      return;
                    }
                    if (pollResult.status === 200 && !d.preview_url) {
                      if (d.status === "rhef_generating" && d.preview_jpg_url) {
                        if (onProgress) onProgress(40, "JPG ready; generating RHE…", { preview_jpg_url: d.preview_jpg_url });
                        attempts++;
                        if (_pollTimedOut()) reject(_pollTimeoutError());
                        else setTimeout(poll, _pollDelay(attempts));
                        return;
                      }
                      reject(new Error(d.code ? buyerMessage(d.code, d.error) : (d.error || "No VSO data for this date")));
                      return;
                    }
                    attempts++;
                    if (_pollTimedOut()) reject(_pollTimeoutError());
                    else setTimeout(poll, _pollDelay(attempts));
                  })
                  .catch(function(err) {
                    clearTimeout(perReqTimer);
                    // AbortError → this single poll attempt timed out
                    // on the wire. Don't fail the whole flow; surface
                    // a slow-network hint via onProgress, count the
                    // attempt, and try again.
                    if (err && err.name === "AbortError") {
                      attempts++;
                      if (_pollTimedOut()) {
                        reject(new Error("Connection too slow — the sharper version kept timing out. Try again on a stronger network."));
                        return;
                      }
                      if (onProgress) onProgress(20 + Math.min(50, (attempts / maxAttempts) * 50), "Slow connection — retrying…");
                      setTimeout(poll, _pollDelay(attempts));
                      return;
                    }
                    // Any other error → bubble up to the .catch on the
                    // outer .then chain so the user sees the real
                    // failure mode.
                    reject(err);
                  });
              }
              // Give the background task a head-start before first poll (JPG often ready in ~3s)
              setTimeout(poll, 2500);
            });
          }
          return Promise.reject(new Error(result.data.code
            ? buyerMessage(result.data.code, result.data.error || result.data.detail)
            : (result.data.error || result.data.detail || "No preview_url")));
        })
        .then(function(urls) {
          return new Promise(function(resolve, reject) {
            var filteredImg = new Image();
            var rawImg = urls.rawUrl ? new Image() : null;
            var jpgImg = urls.jpgUrl ? new Image() : null;
            var need = 1 + (rawImg ? 1 : 0) + (jpgImg ? 1 : 0);
            var done = 0;
            // An <img> on a stalled connection may fire neither load nor
            // error. Without this the promise never settles and rhefFetching
            // stays true forever — the "everything locked on Loading" report.
            var imgTimer = setTimeout(function() {
              reject(new Error("Preview images timed out on a slow connection — retry."));
            }, IMG_LOAD_TIMEOUT_MS);
            function maybeResolve() {
              if (++done >= need) {
                clearTimeout(imgTimer);
                if (onProgress) onProgress(100, "Done");
                resolve({ filteredImg: filteredImg, rawImg: rawImg, jpgImg: jpgImg });
              }
            }
            filteredImg.crossOrigin = "anonymous";
            filteredImg.onload = maybeResolve;
            filteredImg.onerror = function() {
              var img2 = new Image();
              img2.onload = function() { maybeResolve(); };
              img2.onerror = function() { reject(new Error("Failed to load filtered preview")); };
              img2.src = urls.filteredUrl;
            };
            filteredImg.src = urls.filteredUrl;
            if (rawImg) {
              rawImg.crossOrigin = "anonymous";
              rawImg.onload = maybeResolve;
              rawImg.onerror = function() { rawImg = null; maybeResolve(); };
              rawImg.src = urls.rawUrl;
            }
            if (jpgImg && urls.jpgUrl) {
              jpgImg.crossOrigin = "anonymous";
              jpgImg.onload = maybeResolve;
              jpgImg.onerror = function() { jpgImg = null; maybeResolve(); };
              jpgImg.src = urls.jpgUrl;
            }
          });
        });
    }

    /**
     * Apply filter instantly (no animation). Updates canvas and mockups.
     * Use when the target image is already cached so toggle feels immediate.
     */
    function applyFilterInstant(newFilter) {
      if (newFilter === state.editorFilter) return;
      state.editorFilter = newFilter;
      renderCanvas();
      _syncFilterToggleUI(newFilter);
      updateMockupDisplay();
    }

    /**
     * Apply RHEF filter with a radial-outwards wipe from center. Used when RHEF has just loaded.
     */
    function applyFilterWithRadialWipe(newFilter, done) {
      if (newFilter !== "rhef" || !solarCanvas) {
        if (done) done();
        return;
      }
      var cw = solarCanvas.width;
      var ch = solarCanvas.height;
      if (cw <= 0 || ch <= 0) {
        applyFilterInstant("rhef");
        if (done) done();
        return;
      }
      var dataUrlA = solarCanvas.toDataURL("image/png");
      state.editorFilter = "rhef";
      renderCanvas();
      var dataUrlB = solarCanvas.toDataURL("image/png");
      var imgA = new Image();
      var imgB = new Image();
      var loaded = 0;
      function maybeStart() {
        if (++loaded < 2) return;
        var ctx = solarCanvas.getContext("2d");
        var cx = cw / 2, cy = ch / 2;
        var maxR = Math.sqrt(cx * cx + cy * cy) * 1.05;
        var dur = 400;
        var start = performance.now();
        function frame(t) {
          var elapsed = t - start;
          var r = elapsed >= dur ? maxR : (elapsed / dur) * maxR;
          ctx.drawImage(imgA, 0, 0);
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, 2 * Math.PI);
          ctx.clip();
          ctx.drawImage(imgB, 0, 0);
          ctx.restore();
          if (r < maxR) requestAnimationFrame(frame);
          else {
            _syncFilterToggleUI("rhef");
            updateMockupDisplay();
            if (done) done();
          }
        }
        requestAnimationFrame(frame);
      }
      imgA.onload = maybeStart;
      imgB.onload = maybeStart;
      imgA.src = dataUrlA;
      imgB.src = dataUrlB;
    }

    // ── Filter quality timeline ──
    // The tiers form a progression: Original → Filtered → HQ Filtered. The
    // fast Helioviewer "jpg" is no longer a user-facing tier of its own — the
    // sqrt-brightened raw and the jpg look the same now, so the old "Preview"
    // step was a duplicate of "Original" (2026-07-25, Gilly). jpg lives on ONLY
    // as Original's instant first-paint: renderCanvas draws jpgImage while the
    // FITS raw downloads, then swaps to rawBackendImage. So "raw" is ready the
    // moment EITHER the fast jpg or the real FITS frame is in hand.
    // Each step's icon reflects locked/loading/ready; selection auto-advances
    // forward as tiers land unless the user picks one. All co-registered in
    // renderCanvas so panning/cropping survives a quality jump.
    var FILTER_ORDER = ["raw", "rhef", "hq_rhef"];
    function _filterIsReady(f) {
      if (f === "raw") return !!(state.rawBackendImage || state.jpgImage || state.originalImage);
      if (f === "rhef") return !!state.rhefImage;
      if (f === "hq_rhef") return !!(state.hqFilterImage && state.hqFormat === "rhef");
      return false;
    }
    function _filterIsLoading(f) {
      if (f === "raw" || f === "rhef") return !!state.rhefFetching;
      if (f === "hq_rhef") return !!state.hqFetching;
      return false;
    }
    function updateFilterTimelineUI() {
      var toggleEl = document.getElementById("editorFilterToggle");
      if (!toggleEl) return;
      var current = state.editorFilter;
      // Determine the highest-index ready step — used so the connectors
      // between ready steps render in the "completed" color.
      var maxReadyIdx = -1;
      FILTER_ORDER.forEach(function(f, i) { if (_filterIsReady(f)) maxReadyIdx = i; });
      toggleEl.querySelectorAll(".filter-step").forEach(function(step, idx) {
        var f = step.dataset.filter;
        var ready = _filterIsReady(f);
        var loading = _filterIsLoading(f);
        var active = (f === current);
        var status = active ? "active" : (loading ? "loading" : (ready ? "ready" : "locked"));
        step.classList.toggle("active", active);
        step.classList.toggle("ready", ready && !active);
        step.classList.toggle("loading", loading);
        step.classList.toggle("locked", !ready && !loading && !active);
        var statusEl = step.querySelector(".filter-step-status");
        if (statusEl) statusEl.dataset.status = status;
        var radio = step.querySelector('input[name="editorFilter"]');
        if (radio) {
          radio.checked = active;
          // STRESS-013: locked-tier radios were click-able with no
          // feedback (UI label said "LOCKED" but disabled=false). User
          // clicked, nothing happened, silent. Reflect the locked
          // state on the actual input so the click is intercepted and
          // the step + its row both feel non-interactive.
          radio.disabled = (!ready && !loading && !active);
        }
        step.setAttribute("aria-disabled", (!ready && !loading && !active) ? "true" : "false");
      });
      toggleEl.querySelectorAll(".filter-step-connector").forEach(function(c, i) {
        // connector at index i sits between step i and step i+1.
        c.classList.toggle("completed", i < maxReadyIdx);
      });
      if (typeof _syncShareImageStepBtn === "function") _syncShareImageStepBtn();
    }

    // Backwards-compat: existing call sites pass the *intended* filter value
    // and expect us to redraw the toggle to match. Do NOT mutate
    // state.editorFilter here — applyFilterInstant() short-circuits when
    // newFilter === state.editorFilter, so setting it here before that call
    // would silently no-op every quality click. The visual update reads
    // state.editorFilter directly.
    function _syncFilterToggleUI(_filterValue) {
      updateFilterTimelineUI();
      _syncObservationCard();
    }
    /**
     * Auto-advance to the highest-quality ready filter when a new tier lands,
     * unless the user has explicitly clicked an earlier step. Tracked via
     * `state._userFilterPick` set in the click handler — we only advance past
     * what they last picked. Falls through to renderCanvas to keep crop/pan
     * co-registered.
     */
    function maybeAutoAdvanceFilter() {
      if (!state.originalImage) return;
      // While the forced quality cycle (below) is staging Preview → Original →
      // Filtered, let IT drive the tier changes so intermediate tiers aren't
      // skipped. Just keep the timeline UI fresh here.
      if (state._forcedCycleActive) { updateFilterTimelineUI(); return; }
      // handoffLook is "last explicit choice wins" (set by both the confirm
      // bridge and the editor's own toggle, per the click handlers below) —
      // a durable decision, not just the furthest tier reached so far. "raw"
      // (Original) is a hard ceiling: without this, RHEF landing seconds
      // after a fresh wavelength pick would silently promote past an
      // explicit Original pick and flip it to Enhanced. "rhef" (Enhanced)
      // is NOT a ceiling against "hq_rhef" — that's the same look at higher
      // resolution, not a different look, so it still promotes below.
      if (state.handoffLook === "raw") { updateFilterTimelineUI(); return; }
      var current = state.editorFilter;
      var pinIdx = state._userFilterPick != null ? FILTER_ORDER.indexOf(state._userFilterPick) : -1;
      var bestIdx = -1;
      FILTER_ORDER.forEach(function(f, i) { if (_filterIsReady(f)) bestIdx = i; });
      if (bestIdx < 0) { updateFilterTimelineUI(); return; }
      var currentIdx = FILTER_ORDER.indexOf(current);
      // Don't downgrade on a re-render. Only move FORWARD, and only past the
      // user's manually-pinned step (so they can stay on JPG if they want to).
      var target = current;
      if (bestIdx > currentIdx && bestIdx > pinIdx) {
        target = FILTER_ORDER[bestIdx];
      }
      if (target !== current) {
        // applyFilterInstant (not a bare editorFilter assignment) so the
        // raw-vs-filtered mockup set switches along with the canvas — a
        // jpg→raw promotion here used to leave state.mockups pointing at
        // the filtered set until the next manual tier click.
        applyFilterInstant(target);
      } else {
        updateFilterTimelineUI();
      }
    }

    // ── Forced quality cycle on editor entry ──
    // The master quality selector didn't reliably sync each tier's mockup
    // (the product "reduction layer") into the previews, because auto-advance
    // jumped straight to the best-ready tier and skipped the intermediate
    // renders. On editor entry we FORCE a staged pass — Preview → (settle) →
    // Original → (delay) → Filtered — so every tier renders and syncs its
    // mockups by force. Each stage waits for its tier to actually be ready
    // (the backend images arrive asynchronously) and the whole cycle yields
    // the moment the user picks a tier themselves.
    var _qualityCycleTimers = [];
    function _cancelForcedQualityCycle() {
      _qualityCycleTimers.forEach(function (t) { clearTimeout(t); });
      _qualityCycleTimers = [];
      state._forcedCycleActive = false;
    }
    function _forcedAdvance(token, tier, delayMs, onDone) {
      var attempts = 0;
      function finish() { if (typeof onDone === "function") onDone(); }
      function tick() {
        if (token !== state._qualityCycleToken) return;          // superseded by a new image
        if (state._userFilterPick != null) { state._forcedCycleActive = false; return; }  // user took over
        if (!_filterIsReady(tier)) {
          if (++attempts > 30) { finish(); return; }             // give up after ~12s of polling
          var tp = setTimeout(tick, 400);
          _qualityCycleTimers.push(tp);
          return;
        }
        // Advance forward only — never downgrade a tier already reached.
        if (FILTER_ORDER.indexOf(tier) > FILTER_ORDER.indexOf(state.editorFilter)) {
          applyFilterInstant(tier);
        }
        finish();
      }
      var t0 = setTimeout(tick, delayMs);
      _qualityCycleTimers.push(t0);
    }
    function _endForcedQualityCycle(token) {
      if (token !== state._qualityCycleToken) return;
      state._forcedCycleActive = false;
      // Staged cycle done — hand back to normal promotion so HQ Filtered
      // applies if it arrived (or was cached) during the cycle.
      if (state._userFilterPick == null && typeof maybeAutoAdvanceFilter === "function") {
        maybeAutoAdvanceFilter();
      }
    }
    function _runForcedQualityCycle() {
      _cancelForcedQualityCycle();
      var token = (state._qualityCycleToken = (state._qualityCycleToken || 0) + 1);
      state._forcedCycleActive = true;
      // A handoff look is a decision the visitor already made, on a screen
      // whose whole job was making it. Honour it instead of clearing it and
      // staging over the top: the staged cycle exists to show off quality to
      // someone who has not chosen yet.
      if (state.handoffLook) {
        state._forcedCycleActive = false;
        state._userFilterPick = state.handoffLook;
        if (state.editorFilter !== state.handoffLook && _filterIsReady(state.handoffLook)) {
          applyFilterInstant(state.handoffLook);
        } else {
          _syncFilterToggleUI(state.editorFilter);
        }
        return; // later tiers still promote up to the pin via _onTierReady
      }
      state._userFilterPick = null;      // fresh image → clear any prior manual pin
      // Stage 1 — Original now (set to raw on install; paints instantly from
      // the fast jpg fallback, sharpens to FITS). Force a sync.
      if (state.editorFilter !== "raw") {
        applyFilterInstant("raw");
      } else {
        if (typeof renderCanvas === "function") renderCanvas();
        updateMockupDisplay();
      }
      // Stage 2 — Filtered after a delay, gated on the RHEF tier being ready.
      // Diptych: no separate Preview stage (it duplicated Original). When the
      // Filtered stage completes (applied or never became ready), settle
      // briefly, then end so HQ Filtered can auto-apply.
      _forcedAdvance(token, "rhef", 3500, function () {
        var t = setTimeout(function () { _endForcedQualityCycle(token); }, 1500);
        _qualityCycleTimers.push(t);
      });
      // Hard safety cap: never keep the forced state longer than this even if
      // the Filtered stage's callback somehow never fires.
      _qualityCycleTimers.push(setTimeout(function () {
        _endForcedQualityCycle(token);
      }, 14000));
    }

    // ── Mockup display switching ────────────────────────────────
    function updateMockupDisplay() {
      if (state.editorFilter === "raw") {
        state.mockups = state.mockupsRaw;
      } else {
        state.mockups = Object.keys(state.mockupsFiltered).length > 0
          ? state.mockupsFiltered : state.mockupsRaw;
      }
      if (typeof renderProducts === "function") renderProducts();
      if (typeof updatePreviewPaneMockupState === "function") updatePreviewPaneMockupState();
    }

    // ── Editor filter: JPG | Raw | RHEF (all from preview); HQ is separate button ──
    var editorFilterToggleEl = document.getElementById("editorFilterToggle");
    function ensurePreviewFetchedThenApply(filterValue, preferWipe) {
      var dateVal = dateInput ? dateInput.value : "";
      if (!API_BASE || !dateVal) {
        editorFilterToggleEl.querySelector('input[name="editorFilter"][value="' + state.editorFilter + '"]').checked = true;
        showToast("Preview requires backend and date.", "error");
        return;
      }
      if (state.rhefFetching) {
        showToast("Preview images are generating, please wait\u2026", "info");
        editorFilterToggleEl.querySelector('input[name="editorFilter"][value="' + state.editorFilter + '"]').checked = true;
        return;
      }
      if (state.hqFetching && state.editorFilter === "hq_rhef") {
        showToast("High-resolution image is generating in background. It will appear automatically when ready.", "info");
        editorFilterToggleEl.querySelector('input[name="editorFilter"][value="' + state.editorFilter + '"]').checked = true;
        return;
      }
      if (state.rhefFetchPromise) {
        // A fetch is already in-flight — chain onto it; only apply the filter if the user
        // hasn't switched to something else by the time the fetch completes.
        state.rhefFetchPromise.then(function() {
          if (state.editorFilter !== filterValue) { renderCanvas(); return; }
          if (filterValue === "rhef" && preferWipe) applyFilterWithRadialWipe("rhef", function() {});
          else applyFilterInstant(filterValue);
        });
        return;
      }
      state.rhefFetching = true; if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
      updateFilterStatusLine("Requesting preview\u2026", "loading");
      state.rhefFetchPromise = fetchBackendRHEPreview(dateVal, state.wavelength, function(pct, msg, optionalData) {
        updateFilterStatusLine(msg || "Generating preview\u2026", "loading");
        if (optionalData && optionalData.preview_jpg_url) {
          var jpgUrl = (String(optionalData.preview_jpg_url).indexOf("http") === 0) ? optionalData.preview_jpg_url : (API_BASE + optionalData.preview_jpg_url);
          var jpgImg = new Image();
          jpgImg.crossOrigin = "anonymous";
          jpgImg.onload = function() {
            state.jpgImage = jpgImg;
            // Cache the early JPG preview but don't force-switch the user's active filter.
            // Only re-render so the cached fast-paint is used if editorFilter is "raw".
            if (state.editorFilter === "raw") renderCanvas();
            if (typeof maybeAutoAdvanceFilter === "function") maybeAutoAdvanceFilter();
          };
          jpgImg.src = jpgUrl;
        }
      }).then(function(ob) {
        state.rhefImage = ob.filteredImg;
        state.rawBackendImage = ob.rawImg || null;
        state.jpgImage = ob.jpgImg || null;
        state.rhefFetching = false; if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
        state.rhefFetchPromise = null;
        var entry = thumbCache[String(state.wavelength)] || {};
        entry.rhef = state.rhefImage; entry.rawBackend = state.rawBackendImage; entry.jpg = state.jpgImage;
        thumbCache[String(state.wavelength)] = entry;
        updateFilterStatusLine("Preview ready!", "success");
        // Only apply the requested filter if the user hasn't switched away since the fetch started.
        if (state.editorFilter === filterValue) {
          if (filterValue === "rhef" && preferWipe) applyFilterWithRadialWipe("rhef", function() {});
          else applyFilterInstant(filterValue);
        } else {
          // User is on a different filter — re-render so the newly cached images are available
          // (e.g. user is on "raw" and rawBackendImage just arrived).
          renderCanvas();
        }
        if (typeof maybeAutoAdvanceFilter === "function") maybeAutoAdvanceFilter();
      }).catch(function(err) {
        console.error("[Preview] Fetch failed:", err);
        state.rhefFetching = false; if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
        state.rhefFetchPromise = null;
        editorFilterToggleEl.querySelector('input[name="editorFilter"][value="' + state.editorFilter + '"]').checked = true;
        updateFilterStatusLine("Preview unavailable: " + (err.message || err), "error");
      });
    }
    if (editorFilterToggleEl) {
      function handleFilterChange(radio) {
        if (!radio || radio.name !== "editorFilter" || radio.type !== "radio") return;
        var newFilter = radio.value;
        if (newFilter === state.editorFilter) return;
        if (newFilter === "jpg") {
          // state.originalImage is always available as a JPG fallback (renderCanvas uses
          // jpgImage || originalImage), so we can always switch to JPG instantly without
          // waiting for an async fetch.  The old path through ensurePreviewFetchedThenApply
          // was broken: it never updated state.editorFilter before the async fetch, so the
          // resolution check (state.editorFilter === "jpg") always failed and the canvas
          // stayed on whatever it had before.
          applyFilterInstant("jpg");
          return;
        }
        if (newFilter === "rhef") {
          if (state.rhefImage) applyFilterInstant("rhef");
          else ensurePreviewFetchedThenApply("rhef", true);
          return;
        }
        if (newFilter === "raw") {
          // If the backend raw image is already loaded, show it immediately.
          // Otherwise trigger the shared fetch (which retrieves raw + rhef + jpg together).
          if (state.rawBackendImage) applyFilterInstant("raw");
          else ensurePreviewFetchedThenApply("raw", false);
          return;
        }
        if (newFilter === "hq_rhef") {
          var dateForHQ = dateInput ? dateInput.value : "";
          if (state.hqFilterImage && state.hqFormat === "rhef") {
            // HQ already loaded — switch instantly, no dialog needed
            applyFilterInstant("hq_rhef");
          } else {
            // HQ not yet ready: show an info dialog.
            // Do NOT switch the filter — user stays on their current filter (JPG/RAW/RHEF).
            // The HQ will be available when they explicitly switch to hq_rhef.
            var msg = state.hqFetching
              ? "The high-resolution RHEF image is currently being generated in the background and will appear automatically when ready.\n\nAny edits you make now — crop, zoom, pan, adjustments — will be represented in the final product. It is recommended to wait for the high-resolution image to appear before sending to Shopify."
              : "This high-resolution image may take a couple of minutes to generate.\n\nAny edits you make now — crop, zoom, pan, adjustments — will be represented in the final product. It is recommended to wait for the high-resolution image to appear before sending to Shopify.";
            showInfo("HQ Filtered", msg);
            // Start generating if not already in flight (user stays on current filter)
            if (!state.hqFetching && dateForHQ && state.wavelength) {
              startHqFilterGeneration(dateForHQ, state.wavelength, "rhef");
            }
          }
          return;
        }
        applyFilterInstant(newFilter);
      }
      // Click delegate covers both the new .filter-step timeline buttons and
      // any leftover .filter-opt labels (defensive, in case some other code
      // path renders the old markup). preventDefault keeps the underlying
      // radio's default-label behavior from double-firing during async
      // fetches and reverting the user's pick.
      editorFilterToggleEl.addEventListener("click", function(e) {
        var opt = e.target.closest(".filter-step, .filter-opt");
        if (!opt || !editorFilterToggleEl.contains(opt)) return;
        var radio = opt.querySelector('input[name="editorFilter"]');
        if (!radio) return;
        e.preventDefault();
        if (radio.value === state.editorFilter) return;
        // Track the user's manual pick so the auto-advance respects it. If
        // they tap a step that isn't ready yet, treat it as a request (the
        // existing handleFilterChange flow shows the right toast/dialog and
        // schedules the fetch).
        state._userFilterPick = radio.value;
        // The editor toggle outranks the bridge: whichever look they chose
        // LAST is the one that should survive the next image install.
        state.handoffLook = radio.value;
        _cancelForcedQualityCycle();   // user took control — stop forcing the staged cycle
        radio.checked = true;
        _syncFilterToggleUI(radio.value);
        handleFilterChange(radio);
      });
      // Keyboard operability (launch review #7b): the radios are in the
      // tab order and arrow keys fire native `change` events — mirror the
      // click path. Mouse clicks never reach here (the delegate above
      // preventDefault()s them), so this only fires for keyboard/AT.
      editorFilterToggleEl.addEventListener("change", function(e) {
        var radio = e.target;
        if (!radio || radio.name !== "editorFilter") return;
        if (radio.value === state.editorFilter) return;
        state._userFilterPick = radio.value;
        state.handoffLook = radio.value;   // last explicit choice wins
        _cancelForcedQualityCycle();
        _syncFilterToggleUI(radio.value);
        handleFilterChange(radio);
      });
      _syncFilterToggleUI(state.editorFilter);
    }

    // Load thumbnails on date change and on initial page load.
    // Round-2 perf audit (Priya Iyer, P2): `input` fires on every
    // keystroke as the user types a date — N wavelength fetches per
    // character. 250ms trailing-edge debounce holds the request until
    // the typing pauses, so a single date entry costs one network burst
    // instead of 8. The "change" event stays unbuffered because it
    // fires once on commit (picker selection, blur, Enter).
    // ── HEK best-time-of-day auto-fill ──────────────────────────────
    // For each date the user picks, query the backend's HEK endpoint and
    // (a) auto-populate the time-of-day input with the peak time of the
    // most striking event, and (b) surface a small badge above the
    // wavelength grid describing the event. Ranking is server-side and
    // locked: CMEs / prominence eruptions above flares (flares oversaturate
    // at 193 Å), then largest active region, then noon fallback.
    //
    // We DON'T fire on the fixed landing date 2014-10-24: the persistent
    // HQ + Printify-mockup cache is keyed at 12:00 UTC, and shifting the
    // time would defeat both caches on the very first paint. The badge is
    // hidden in that case — the user sees the eye-candy default at noon
    // and the HEK pick kicks in the moment they choose their own date.
    var hekPickerSection = document.getElementById("hekPickerSection");
    var hekTileGrid = document.getElementById("hekTileGrid");
    var wlSuggestCaption = document.getElementById("wlSuggestCaption");
    // Latch: once the user manually edits the time input we stop
    // overwriting it from HEK. Avoids surprising the user who wants a
    // specific UTC hour.
    var _userTouchedTime = false;
    var _userTouchedWavelength = false;
    if (timeInput) {
      timeInput.addEventListener("input", function () { _userTouchedTime = true; });
    }

    // ── Wavelength auto-suggest from HEK event type ────────────────
    // Locked policy plus on-disk-vs-limb branch for filament eruptions:
    //   CME                        → 193 (warm corona; bright disturbances)
    //   Filament/prominence on-disk → 193 (arcade + dimming dominate;
    //                                 chromospheric foot-points overwhelm 304)
    //   Filament/prominence off-limb→ 304 (cool He II glows in prominences)
    //   Flare ≥ M5                 → 131 (hot Fe XXI / Fe XXIII, ~10–15 MK)
    //   Flare  < M5                → 171 (post-flare loops dominate)
    //   Active region              → 171 (loop tracers, Patricia-confirmed)
    //   Quiet day                  → 171 (default photogenic corona)
    function _suggestWavelengthFor(event) {
      if (!event || event.fallback) {
        return { wl: 171, why: "171 Å shows the quiet corona well" };
      }
      var code = event.event_code;
      if (code === "CE") return { wl: 193, why: "CMEs show best in the warm corona" };
      if (code === "FE") {
        // on_disk may be true, false, or null (unknown). Default to disk
        // because most FEs catalogued by HEK are on-disk filament rises.
        if (event.on_disk === false) {
          return { wl: 304, why: "off-limb prominences glow brightest in cool helium" };
        }
        return { wl: 193, why: "on-disk filament arcade + dimming show best in the warm corona" };
      }
      if (code === "FL") {
        var goes = String(event.goes_class || "").toUpperCase();
        // Magnitude > 5 within letter, or X-class always
        var bigFlare = goes.charAt(0) === "X" ||
                       (goes.charAt(0) === "M" && parseFloat(goes.slice(1)) >= 5);
        // 131 Å (Fe XXI ~10 MK) is technically where flaring plasma peaks,
        // but it saturates ferociously at X-class peaks (Lemen 2012's
        // dynamic range can't hold the bloom), and the resulting raw
        // frame is a washed-out blob. 211 Å (Fe XIV ~2 MK) shows the
        // active region around the flare cleanly without the saturation
        // bloom — the picture you actually want printed.
        if (bigFlare) return { wl: 211, why: "211 Å shows the flare's active region without 131 Å's saturation bloom" };
        return { wl: 171, why: "post-flare loops show best in the warm corona" };
      }
      if (code === "AR") return { wl: 171, why: "active-region loops trace magnetic structure" };
      return { wl: 193, why: "193 Å is the default photogenic corona view" };
    }

    // ── "See the Sun" auto-advance ───────────────────────────────
    // The birthday/custom-date flow used to expand the fine-tune panel and
    // WAIT for the user to click a wavelength tile. Nothing said to do that,
    // and the panel is literally headed "Fine-tune time & wavelength
    // (optional)" — so the only way forward was marked optional. Two
    // independent usability testers (2026-07-28) both dead-ended here: the
    // product preview and Buy button were gone and the page ran straight into
    // the footer. Both would have abandoned the purchase.
    //
    // "See the Sun" now keeps its promise: once HEK names the day's best
    // moment we click the suggested wavelength ourselves, which runs the
    // normal image pipeline and lands the user in the editor. The fine-tune
    // panel stays open behind them, so choosing a different tile still works.
    var _autoSunPending = false;
    var _autoSunTimer = null;
    function _armAutoSun() {
      _autoSunPending = true;
      clearTimeout(_autoSunTimer);
      // Safety net: never strand the user if HEK is slow or never answers.
      // 193 Å is the default photogenic corona view (see _suggestWavelengthFor).
      _autoSunTimer = setTimeout(function () { _fireAutoSun(193); }, 6000);
    }
    function _cancelAutoSun() {
      _autoSunPending = false;
      clearTimeout(_autoSunTimer);
      _autoSunTimer = null;
    }
    function _fireAutoSun(wl) {
      if (!_autoSunPending) return;
      _cancelAutoSun();
      if (!wlGrid) return;
      var tile = wlGrid.querySelector('.wl-card[data-wl="' + (wl || 193) + '"]') ||
                 wlGrid.querySelector('.wl-card[data-wl="193"]') ||
                 wlGrid.querySelector('.wl-card');
      if (!tile) return;
      // Don't fight a user who got there first — but test the USER-INTENT
      // latch, not `.selected`. A tile can already carry `.selected` from the
      // landing default (193 A), and guarding on that made this a silent
      // no-op: the tile looked chosen, yet loadHelioviewerPreview never ran,
      // so no main-canvas image was ever requested and the editor never
      // opened. Verified on prod: tile-grid thumbs loaded, zero size=512
      // requests.
      if (_userTouchedWavelength) return;
      // "See the Sun" IS the commit: the visitor pressed the button and is
      // waiting to be taken somewhere. Drive this through the same commit
      // latch the "See this wavelength" button uses (_wlCommitting +
      // clearing holdImageStep), because the tile handler otherwise treats
      // ANY tile click as mere TUNING and sets state.holdImageStep = true
      // (see the comment at that assignment). That flag then fails every
      // advance branch in _installPreviewImage, so the pipeline would fetch
      // HEK, thumbnails and the preview correctly and still leave the
      // visitor sitting on step 1 with no image, no look bridge and no
      // error — the primary CTA looking simply dead.
      //
      // Found by the persona panel, 2026-08-18: 0 of 7 personas ever
      // reached the product grid through this path. It escaped every
      // earlier check because the manual verifications had all driven the
      // *committing* button, which clears the flag, rather than the button
      // an actual visitor presses.
      _wlCommitting = true;
      state.holdImageStep = false;
      try { tile.click(); } finally { _wlCommitting = false; }
    }

    var _lastSuggestionKey = "";  // dedup aria-live announcements
    function _applyWavelengthSuggestion(event) {
      var s = _suggestWavelengthFor(event);
      // If the user has already explicitly picked a wavelength (e.g. via
      // a vibe-card), the suggestion would contradict their choice. Only
      // surface the caption when the suggestion matches their current
      // wavelength OR they haven't touched a wavelength tile yet.
      var currentWl = state && state.wavelength ? parseInt(state.wavelength, 10) : null;
      var captionApplies = !_userTouchedWavelength || currentWl === s.wl;
      if (wlSuggestCaption) {
        if (captionApplies) {
          // Pull the colour tone from the existing wavelength tile label so
          // the suggestion reads in plain language ("the amber view") and
          // anchors the number to the visual.
          var tone = "";
          if (wlGrid) {
            var tile = wlGrid.querySelector('.wl-card[data-wl="' + s.wl + '"] .wl-label');
            if (tile) {
              // First text node only: the <br> + wl-sci span would glue
              // "193 Å" onto the tone ("the classic sun193 å").
              var fn = tile.firstChild;
              var raw = fn && fn.nodeType === 3 ? fn.textContent : (tile.textContent || "");
              var first = raw.split("·")[0].trim().replace(/^the\s+/i, "");
              if (first) tone = first.toLowerCase();
            }
          }
          var toneFrag = tone ? " (the " + escapeHtml(tone) + " view)" : "";
          // Dedup: if the same suggestion is being re-applied, skip the
          // DOM rewrite so aria-live doesn't spam screen readers.
          var key = s.wl + "|" + tone + "|" + s.why;
          if (key === _lastSuggestionKey) return;
          _lastSuggestionKey = key;
          wlSuggestCaption.classList.remove("hidden");
          wlSuggestCaption.innerHTML =
            "We picked <strong>" + s.wl + " Å</strong>" + toneFrag + ": " +
            escapeHtml(s.why) + ". Want a different look? Tap any tile.";
        } else {
          // Suggestion conflicts with user's explicit pick — instead
          // of going silent, surface a short note that respects the
          // user's choice but offers the HEK pick as a one-click swap
          // (persona-sweep finding: silently hiding the suggestion
          // left users wondering whether their wavelength matched the
          // catalogued event).
          var swapTone = "";
          if (wlGrid) {
            var swapTile = wlGrid.querySelector('.wl-card[data-wl="' + s.wl + '"] .wl-label');
            if (swapTile) {
              var swapFirst = (swapTile.textContent || "").split("·")[0].trim();
              if (swapFirst) swapTone = swapFirst.toLowerCase();
            }
          }
          var swapKey = "conflict|" + currentWl + "|" + s.wl;
          if (swapKey === _lastSuggestionKey) return;
          _lastSuggestionKey = swapKey;
          wlSuggestCaption.classList.remove("hidden");
          wlSuggestCaption.innerHTML =
            "Sticking with your <strong>" + currentWl + " Å</strong> — " +
            "the catalogued event peaks at " +
            '<button type="button" class="wl-suggest-swap" data-wl="' + s.wl + '" ' +
            'style="background:transparent;border:0;color:var(--accent-corona,#ffb347);' +
            'text-decoration:underline;cursor:pointer;font:inherit;padding:0;">' +
            s.wl + " Å" + (swapTone ? " (" + escapeHtml(swapTone) + ")" : "") +
            "</button> if you want to swap.";
          var swapBtn = wlSuggestCaption.querySelector(".wl-suggest-swap");
          if (swapBtn) {
            swapBtn.addEventListener("click", function () {
              var tile = wlGrid && wlGrid.querySelector('.wl-card[data-wl="' + s.wl + '"]');
              if (tile) tile.click();
            });
          }
        }
      }
      // Visual ring on the suggested tile, only if the user hasn't picked
      // their own wavelength yet.
      if (wlGrid && !_userTouchedWavelength) {
        wlGrid.querySelectorAll(".wl-card.is-suggested").forEach(function (el) {
          el.classList.remove("is-suggested");
        });
        var ringTile = wlGrid.querySelector('.wl-card[data-wl="' + s.wl + '"]');
        if (ringTile) ringTile.classList.add("is-suggested");
      }
    }

    // ── HEK 4-tile picker ──────────────────────────────────────────
    var _hekFetchToken = 0;
    var _hekCurrentEvents = [];   // events currently rendered in the grid
    var _hekSelectedRank = null;  // 1-based rank of the picked tile, or "custom"

    // Time arithmetic for the [-]/[+] fine-tuner. ±1 minute steps,
    // wrapping at the day boundary so step-back at 00:00 goes to 23:59.
    function _hhmmAddMinutes(hhmm, delta) {
      var m = /^(\d{1,2}):(\d{2})/.exec(hhmm || "");
      var hh = m ? parseInt(m[1], 10) : 12;
      var mm = m ? parseInt(m[2], 10) : 0;
      var total = ((hh * 60 + mm + delta) % 1440 + 1440) % 1440;
      var nh = Math.floor(total / 60), nm = total % 60;
      return (nh < 10 ? "0" + nh : nh) + ":" + (nm < 10 ? "0" + nm : nm);
    }

    function _updateCustomTimeDisplay(hhmm) {
      var d = document.getElementById("hekTimeDisplay");
      if (d) d.textContent = hhmm;
      // Keep the exact-time input in sync so the picker opens at the
      // current value and reflects [-]/[+] step changes.
      var ex = document.getElementById("hekTimeExact");
      if (ex && ex.value !== hhmm) ex.value = hhmm;
    }

    // Debounced JPG-preview refresh: after the user stops clicking
    // [-]/[+] for ~1.5 s, fire a "change" on #solarTime so the existing
    // pipeline (loadWavelengthThumbnails + active wavelength reload)
    // picks up the new time. While the user is still tapping, the
    // display updates immediately but the network calls are coalesced.
    var _fineTuneTimer = null;
    var _FINE_TUNE_DEBOUNCE_MS = 1500;
    function _scheduleFineTuneRefresh() {
      if (!timeInput) return;
      clearTimeout(_fineTuneTimer);
      _fineTuneTimer = setTimeout(function () {
        timeInput.dispatchEvent(new Event("change", { bubbles: true }));
      }, _FINE_TUNE_DEBOUNCE_MS);
    }

    function _eventTileAccessibleName(event) {
      // Per a11y agent: rank goes IN the accessible name, not just visual.
      var rankPhrase =
        event.rank === 1 ? "Top pick. " :
        event.rank === 2 ? "Second pick. " :
        event.rank === 3 ? "Third pick. " : "";
      var typePhrase = event.event_type || "Event";
      var timePhrase = "at " + event.time_utc + " UTC";
      var metaPhrase = "";
      if (event.goes_class) {
        metaPhrase = "GOES class " + event.goes_class + ". ";
      } else if (event.intensity_label) {
        metaPhrase = event.intensity_label + ". ";
      } else if (event.ar_number) {
        metaPhrase = "NOAA active region " + event.ar_number + ". ";
      }
      return rankPhrase + typePhrase + " " + timePhrase + ". " + metaPhrase + "Select this moment.";
    }

    function _eventTileHTML(event, isFirstRadio) {
      var rankClass = event.rank === 1 ? "is-top" : "";
      var fallbackClass = event.fallback ? "is-fallback" : "";
      var rankLabel = escapeHtml(event.rank_label || "");
      var time = escapeHtml(event.time_utc || "12:00");
      var type = escapeHtml(event.event_type || "—");
      var metaHtml = "";
      if (event.goes_class) {
        var cls = String(event.goes_class).charAt(0).toUpperCase();
        metaHtml = '<span class="hek-tile-goes" data-cls="' + escapeHtml(cls) + '">' +
                   escapeHtml(event.goes_class) + '-class flare</span>';
      } else if (event.intensity_label) {
        metaHtml = '<span class="hek-tile-meta">' + escapeHtml(event.intensity_label) + '</span>';
      } else if (event.ar_number) {
        metaHtml = '<span class="hek-tile-meta">NOAA AR ' + escapeHtml(String(event.ar_number)) + '</span>';
      } else if (event.fallback) {
        metaHtml = '<span class="hek-tile-meta">A calm, quiet Sun that day</span>';
      }
      // Roving tabindex per WAI-ARIA radiogroup pattern: only the first
      // (or currently-checked) radio is tabbable; the rest are tabindex=-1
      // and reached via arrow keys. _selectHekTile keeps this in sync.
      var tabIndex = isFirstRadio ? "0" : "-1";
      return '<button type="button" class="hek-tile ' + rankClass + ' ' + fallbackClass + '"' +
             ' role="radio" aria-checked="false" tabindex="' + tabIndex + '"' +
             ' data-hek-rank="' + event.rank + '"' +
             ' data-hek-time="' + escapeHtml(event.time_utc || "12:00") + '"' +
             ' aria-label="' + escapeHtml(_eventTileAccessibleName(event)) + '">' +
             '<span class="hek-tile-rank">' + rankLabel + '</span>' +
             '<span class="hek-tile-time">' + time + ' UTC</span>' +
             '<span class="hek-tile-type">' + type + '</span>' +
             metaHtml +
             '</button>';
    }

    function _customTileHTML(initialTime) {
      var display = initialTime && /^\d{2}:\d{2}/.test(initialTime) ? initialTime.slice(0, 5) : "12:00";
      // role="group" (not "radio") per the a11y audit: a radio cannot
      // contain interactive descendants (the [-] / [+] buttons). The
      // tile lives as a sibling of the event radios in the same CSS
      // grid; the radiogroup's arrow-key handler skips it.
      //
      // Time is mutated by [-] / [+] (±1 minute each), which writes back
      // to #solarTime. After 1.5s with no further clicks (a debounced
      // window), a "change" event fires on #solarTime so the JPG preview
      // pipeline (loadWavelengthThumbnails) reloads at the new time.
      // Hour rolls over at 24, minute rolls over at 60 (wraps the hour).
      return '<div class="hek-tile hek-tile-custom" role="group"' +
             ' data-hek-rank="custom" aria-label="Fine-tune the time of day">' +
             '<span class="hek-tile-rank">Fine-tune time</span>' +
             '<div class="hek-time-fine">' +
               '<button type="button" class="hek-time-step" data-step="-5" aria-label="Decrease time by five minutes">−</button>' +
               '<span class="hek-time-display" id="hekTimeDisplay" aria-live="polite">' + escapeHtml(display) + '</span>' +
               '<button type="button" class="hek-time-step" data-step="5" aria-label="Increase time by five minutes">+</button>' +
             '</div>' +
             '<div class="hek-time-exact">' +
               '<label for="hekTimeExact" class="hek-time-exact-label">Or pick exact:</label>' +
               '<input type="time" id="hekTimeExact" class="hek-time-exact-input"' +
                 ' step="60" value="' + escapeHtml(display) + '"' +
                 ' aria-label="Pick an exact time of day">' +
             '</div>' +
             '<div class="hek-time-scrub">' +
               '<label for="hekTimeScrub" class="hek-time-exact-label">Or scan the day:</label>' +
               '<div class="hek-time-scrub-row">' +
                 // MH-17: the track and, under it, the day's ranked events
                 // as ticks (aria-hidden: the event tiles are the list).
                 '<div class="hek-time-scrub-track">' +
                   '<input type="range" id="hekTimeScrub" class="hek-time-scrub-input"' +
                     ' min="0" max="23" step="1" value="' + escapeHtml(display.slice(0, 2)) + '"' +
                     ' aria-label="Scan hours of the day, 0 to 23 UTC">' +
                   '<div class="hek-time-scrub-ticks" id="hekTimeScrubTicks" aria-hidden="true"></div>' +
                 '</div>' +
                 '<div class="hek-time-scrub-well" id="hekTimeScrubWell" aria-hidden="true"></div>' +
               '</div>' +
               // MH-17 (optional, off by default): rings where the ranked
               // events happened, over the preview frame only.
               '<label class="hek-show-events"><input type="checkbox" id="hekShowEvents"> Show where on the Sun <span class="hek-event-chip">preview only, not printed</span></label>' +
             '</div>' +
             '<span class="hek-tile-meta">UTC</span>' +
             '</div>';
    }

    function _renderHekSkeleton() {
      if (!hekTileGrid) return;
      // Clear JS state too, not just the DOM tiles. Without this, stale
      // events from the previous date's payload could be observed by
      // anything that read _hekCurrentEvents between skeleton render and
      // new tiles landing (friction-audit agent saw 2014-10-22 events
      // appear momentarily after switching to 2019-05-10).
      _hekCurrentEvents = [];
      _hekSelectedRank = null;
      hekTileGrid.innerHTML =
        '<div class="hek-tile is-skeleton" aria-hidden="true"></div>' +
        '<div class="hek-tile is-skeleton" aria-hidden="true"></div>' +
        '<div class="hek-tile is-skeleton" aria-hidden="true"></div>' +
        _customTileHTML(timeInput ? timeInput.value : "12:00");
      if (typeof _wireTimeScrubber === "function") _wireTimeScrubber();
    }

    function _renderHekTiles(payload, dateStr) {
      if (!hekTileGrid || !hekPickerSection) return;
      hekPickerSection.classList.remove("hidden");
      _hekCurrentEvents = (payload && payload.events) ? payload.events.slice(0, 3) : [];
      var html = _hekCurrentEvents.map(function (e, i) {
        return _eventTileHTML(e, i === 0);
      }).join("");
      html += _customTileHTML(timeInput ? timeInput.value : "12:00");
      hekTileGrid.innerHTML = html;
      if (typeof _wireTimeScrubber === "function") _wireTimeScrubber();
      _hekSelectedRank = null;
      // Update subhead per state
      var sub = document.getElementById("hekPickerSub");
      if (sub) {
        if (!_hekCurrentEvents.length || (_hekCurrentEvents.length === 1 && _hekCurrentEvents[0].fallback)) {
          sub.textContent = "The Sun was calm on " + dateStr + " — a clean, quiet portrait. We'll use midday, or pick your own time below.";
        } else {
          sub.textContent = "Top " + _hekCurrentEvents.length +
            " event" + (_hekCurrentEvents.length === 1 ? "" : "s") +
            " for " + dateStr + ", or set a custom time.";
        }
      }
    }

    function _selectHekTile(tile) {
      if (!tile) return;
      hekTileGrid.querySelectorAll('.hek-tile[role="radio"]').forEach(function (t) {
        t.setAttribute("aria-checked", "false");
        t.setAttribute("tabindex", "-1");
      });
      tile.setAttribute("aria-checked", "true");
      tile.setAttribute("tabindex", "0");  // roving tabindex follows selection
    }

    function _applyHekTimePick(timeStr, eventOrNull) {
      // Push the time into the canonical time input and re-trigger the
      // tile-thumbnail / preview pipeline. Mark the user as "not having
      // touched" the time so the latch doesn't fight subsequent picks.
      if (!timeInput) return;
      _userTouchedTime = false;
      if (timeInput.value !== timeStr) {
        timeInput.value = timeStr;
        timeInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
      // Mirror the chosen time into the fine-tune display so the
      // [-]/[+] starting point matches the picked event.
      _updateCustomTimeDisplay(timeStr);
      // Wavelength suggestion — only when picking a real event.
      if (eventOrNull) _applyWavelengthSuggestion(eventOrNull);
    }

    function _pickEventTile(tile) {
      var rank = parseInt(tile.getAttribute("data-hek-rank"), 10);
      var t = tile.getAttribute("data-hek-time") || "12:00";
      var event = _hekCurrentEvents[rank - 1] || null;
      _selectHekTile(tile);
      _hekSelectedRank = rank;
      _applyHekTimePick(t, event);
    }

    // Shared time-set helper used by both the [-]/[+] step buttons and
    // the native <input type="time"> exact picker. Mutates #solarTime
    // (without firing change yet), updates the display + exact input,
    // un-checks event radios, marks user-touched, schedules refresh.
    function _applyFineTuneTime(next) {
      if (!timeInput) return;
      timeInput.value = next;
      _updateCustomTimeDisplay(next);
      if (hekTileGrid) {
        hekTileGrid.querySelectorAll('.hek-tile[role="radio"]').forEach(function (t) {
          t.setAttribute("aria-checked", "false");
        });
      }
      _hekSelectedRank = "custom";
      _userTouchedTime = true;
      _scheduleFineTuneRefresh();
    }

    if (hekTileGrid) {
      hekTileGrid.addEventListener("click", function (e) {
        // [-] / [+] fine-tune buttons: ±5-min step, immediate display
        // update, debounced JPG-preview refresh.
        var stepBtn = e.target.closest(".hek-time-step");
        if (stepBtn) {
          var delta = parseInt(stepBtn.getAttribute("data-step"), 10) || 0;
          var current = (timeInput && timeInput.value) || "12:00";
          _applyFineTuneTime(_hhmmAddMinutes(current, delta));
          return;
        }
        var tile = e.target.closest(".hek-tile[role='radio']");
        if (!tile) return;
        _pickEventTile(tile);
      });

      // Native <input type="time"> exact-pick listener — delegated since
      // the input is rebuilt by _renderHekTiles on every date change.
      // Same flow as a [-]/[+] step: stamps #solarTime, updates the
      // display, un-checks radios, debounces the preview refresh.
      hekTileGrid.addEventListener("input", function (e) {
        var t = e.target.closest("#hekTimeExact");
        if (!t) return;
        var v = t.value;
        if (!/^\d{2}:\d{2}/.test(v)) return;
        _applyFineTuneTime(v.slice(0, 5));
      });

      // Surface a visible hint when the user commits an invalid value
      // (e.g. 99:99, 25:00). HTML5 type=time silently clears these
      // when they fail validation, leaving the user staring at an
      // empty input with no clue what happened. validity.badInput
      // catches the "typed but unparseable" case. Beta-tester crew
      // filed: silent-clear is indistinguishable from "the field
      // ate my keystrokes".
      hekTileGrid.addEventListener("change", function (e) {
        var t = e.target.closest("#hekTimeExact");
        if (!t) return;
        if (t.validity && t.validity.badInput) {
          showToast("Time must be HH:MM (00–23 : 00–59). Cleared.", "error");
        }
      });

      // WAI-ARIA radiogroup keyboard pattern: arrow keys cycle through
      // role="radio" siblings (skipping the custom group), Home/End jump
      // to ends, Space/Enter activate the focused radio. Without this,
      // keyboard users could Tab through but not arrow-select, which
      // regresses Sam's editor-tablist precedent from May 2026.
      hekTileGrid.addEventListener("keydown", function (e) {
        var current = e.target.closest('.hek-tile[role="radio"]');
        if (!current) return;
        var radios = Array.prototype.slice.call(
          hekTileGrid.querySelectorAll('.hek-tile[role="radio"]')
        );
        if (!radios.length) return;
        var idx = radios.indexOf(current);
        var nextIdx = null;
        switch (e.key) {
          case "ArrowRight":
          case "ArrowDown":
            nextIdx = (idx + 1) % radios.length;
            break;
          case "ArrowLeft":
          case "ArrowUp":
            nextIdx = (idx - 1 + radios.length) % radios.length;
            break;
          case "Home":
            nextIdx = 0;
            break;
          case "End":
            nextIdx = radios.length - 1;
            break;
          case " ":
          case "Enter":
            e.preventDefault();
            _pickEventTile(current);
            return;
          default:
            return;
        }
        if (nextIdx !== null) {
          e.preventDefault();
          var next = radios[nextIdx];
          _pickEventTile(next);  // selection follows focus inside radiogroup
          next.focus({ preventScroll: false });
        }
      });
    }

    function fetchHEKEvents(dateStr) {
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
      // Skip the fixed landing default so we don't bust the noon-keyed
      // HQ + Printify-mockup caches on first paint.
      if (dateStr === "2014-10-24" && state.isDefaultActive) {
        if (hekPickerSection) hekPickerSection.classList.add("hidden");
        return;
      }
      var token = ++_hekFetchToken;
      _renderHekSkeleton();
      if (hekPickerSection) hekPickerSection.classList.remove("hidden");
      var sub = document.getElementById("hekPickerSub");
      if (sub) sub.textContent = "Looking up the day’s top events…";
      // Hard 12s timeout. Without this the skeleton sits forever when
      // HEK is slow or down (UX agent reproduced this — skeleton hung
      // for 10+ s while the rest of the page advanced). The fallback
      // path below renders a single "noon UTC" tile so the picker
      // always reaches a usable state.
      var ctrl = (typeof AbortController === "function") ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (token !== _hekFetchToken) return;
        if (ctrl) try { ctrl.abort(); } catch (_e) {}
        _renderHekTiles({ events: [{
          rank: 1, rank_label: "Noon UTC (HEK slow — using fallback)",
          time_utc: "12:00", peak_time_iso: dateStr + "T12:00:00",
          event_type: "Noon UTC", event_code: null, family: null, tier: 4,
          fallback: true,
        }] }, dateStr);
      }, 12000);
      // ONE silent retry before we conclude anything. A tester saw
      // "No notable events catalogued for 2024-05-10" — the site's own hero
      // date, which has a CME and an X3.9 flare — because the FIRST request
      // came back net::ERR_ABORTED (cold backend / superseded in-flight
      // request) and the identical URL returned 200 moments later. Claiming
      // "no events" when we simply failed to ask is a lie to the customer.
      // (Usability sweep 2026-07-28.)
      function _hekFetchOnce(attempt) {
        return fetch("/api/hek/best_time?date=" + encodeURIComponent(dateStr),
                     { cache: "no-store", signal: ctrl ? ctrl.signal : undefined })
          .then(function (r) { return r.ok ? r.json() : null; })
          .catch(function (err) {
            var aborted = err && err.name === "AbortError";
            if (attempt === 0 && !aborted && token === _hekFetchToken) {
              return new Promise(function (res) { setTimeout(res, 900); })
                .then(function () { return _hekFetchOnce(1); });
            }
            throw err;
          });
      }
      _hekFetchOnce(0)
        .then(function (data) {
          clearTimeout(timer);
          if (token !== _hekFetchToken) return;
          if (!data) {
            _renderHekTiles({ events: [{
              rank: 1, rank_label: "Midday",
              time_utc: "12:00", peak_time_iso: dateStr + "T12:00:00",
              event_type: "Midday", event_code: null, family: null, tier: 4,
              fallback: true,
            }] }, dateStr);
            // Say what actually happened: we couldn't check. Do NOT reuse the
            // "the Sun was calm" copy — that asserts something we don't know.
            var _subEl = document.getElementById("hekPickerSub");
            if (_subEl) {
              _subEl.textContent = "Couldn't check the day's events just now — using midday. " +
                                   "You can set your own time below.";
            }
            return;
          }
          _renderHekTiles(data, dateStr);
          // Auto-fill the time. If the user has already set the time
          // input (e.g. via vibe-card preset), try to match it to one of
          // the returned events within 5 min and pre-check that tile —
          // gives the visual confirmation that the vibe card's choice
          // lined up with a real catalogued event. Otherwise pre-check
          // the top pick.
          var presetTime = timeInput && _userTouchedTime ? timeInput.value : null;
          var events = (data.events || []);
          var matchIdx = -1;
          if (presetTime && /^\d{2}:\d{2}/.test(presetTime)) {
            var presetMin = parseInt(presetTime.slice(0, 2), 10) * 60 +
                            parseInt(presetTime.slice(3, 5), 10);
            for (var i = 0; i < events.length; i++) {
              if (!events[i].time_utc) continue;
              var em = parseInt(events[i].time_utc.slice(0, 2), 10) * 60 +
                       parseInt(events[i].time_utc.slice(3, 5), 10);
              if (Math.abs(em - presetMin) <= 5) { matchIdx = i; break; }
            }
          }
          var picked = matchIdx >= 0 ? events[matchIdx] : (events[0] || null);
          if (picked && timeInput) {
            // Only overwrite the time field if there's no preset OR the
            // preset matches an event (in which case we snap to the
            // event's exact peak time).
            var shouldWriteTime = !presetTime || matchIdx >= 0;
            if (shouldWriteTime && timeInput.value !== picked.time_utc) {
              timeInput.value = picked.time_utc;
              timeInput.dispatchEvent(new Event("change", { bubbles: true }));
            }
            _updateCustomTimeDisplay(timeInput.value || picked.time_utc);
            var pickedRank = matchIdx >= 0 ? (matchIdx + 1) : 1;
            var pickedTile = hekTileGrid.querySelector('.hek-tile[data-hek-rank="' + pickedRank + '"]');
            if (pickedTile) pickedTile.setAttribute("aria-checked", "true");
            _hekSelectedRank = pickedRank;
            if (!_userTouchedWavelength) _applyWavelengthSuggestion(picked);
            // "See the Sun" is waiting on us — show the Sun.
            if (_autoSunPending) {
              var _sw = _suggestWavelengthFor(picked);
              _fireAutoSun(_sw && _sw.wl);
            }
          } else if (timeInput) {
            // No events at all (edge case) — just update the display.
            _updateCustomTimeDisplay(timeInput.value || "12:00");
            if (_autoSunPending) _fireAutoSun(193);
          }
        })
        .catch(function () {
          clearTimeout(timer);
          if (token !== _hekFetchToken) return;
          _renderHekTiles({ events: [{
            rank: 1, rank_label: "Midday",
            time_utc: "12:00", peak_time_iso: dateStr + "T12:00:00",
            event_type: "Midday", event_code: null, family: null, tier: 4,
            fallback: true,
          }] }, dateStr);
          var _subErr = document.getElementById("hekPickerSub");
          if (_subErr) {
            _subErr.textContent = "Couldn't check the day's events just now — using midday. " +
                                  "You can set your own time below.";
          }
          // A failed event lookup must not cost the user their Sun — the
          // date is still perfectly renderable at midday.
          if (_autoSunPending) _fireAutoSun(193);
        });
    }

    // Backward-compat alias (some earlier code paths reference fetchHEKBestTime).
    var fetchHEKBestTime = fetchHEKEvents;

    // Track explicit wavelength clicks so we don't override the user's
    // pick when a later HEK call suggests something else.
    if (wlGrid) {
      wlGrid.addEventListener("click", function (e) {
        if (e.target && e.target.closest(".wl-card")) {
          _userTouchedWavelength = true;
        }
      }, true);
    }

    // ── Vibe-grid card click handlers ──────────────────────────────
    // A vibe card pre-fills date + wavelength + time, then scrolls down
    // to the configurator and fires the existing pipeline. Today's card
    // gets its date set dynamically on landing.
    function _prefersReducedMotion() {
      try { return matchMedia("(prefers-reduced-motion: reduce)").matches; }
      catch (_e) { return false; }
    }
    // Manifest of pre-warmed HQ Raw + RHEF tiles. Populated async on load
    // from /asset/default/vibe_manifest.json. Used by the vibe cards to
    // (a) show the high-fidelity thumb instead of a Helioviewer JPG, and
    // (b) enable the per-card Raw/RHEF tier toggle once the narrative
    // master reveal has fired.
    var _vibeManifest = null;
    function _loadVibeManifest() {
      return fetch("/asset/default/vibe_manifest.json", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; })
        .then(function (json) {
          _vibeManifest = (json && json.vibes) ? json.vibes : null;
          _buildWlThumbCacheIndex();
          return _vibeManifest;
        });
    }

    // ── In-memory thumb URL → loaded Image() LRU cache ────────────
    // Per the rate-limit agent's recommendation: a small front-end
    // cache eliminates duplicate Helioviewer fetches when the user
    // toggles Raw/RHEF or fine-tunes the time. 20 entries × ~100KB
    // ≈ 2 MB; trivial. Eviction is FIFO via Map insertion order.
    var _THUMB_CACHE_MAX = 20;
    var _thumbCache = new Map();
    function _thumbCacheGet(url) {
      if (!_thumbCache.has(url)) return null;
      // Touch (re-insert) to push it to the back of the LRU order.
      var v = _thumbCache.get(url);
      _thumbCache.delete(url);
      _thumbCache.set(url, v);
      return v;
    }
    function _thumbCacheSet(url, img) {
      if (_thumbCache.has(url)) _thumbCache.delete(url);
      _thumbCache.set(url, img);
      while (_thumbCache.size > _THUMB_CACHE_MAX) {
        var first = _thumbCache.keys().next().value;
        _thumbCache.delete(first);
      }
    }

    // ── Time-of-day scrubber (fine-tune tile) ──────────────────────
    // A 0–23 hour range input for quickly scanning a day's images. Shares
    // the _thumbCache LRU above so scrubbing back over an hour already
    // seen (or already idle-prefetched) is instant. Idle-prefetches the
    // neighbouring ±1 hour so the common "nudge one hour either way"
    // motion feels instant too, capped well under the backend's 60/min/IP
    // limit — every URL is a durable 30-day edge key, so this amortizes
    // across all visitors, not just this session.
    var _scrubDebounceTimer = null;
    var _scrubPrefetchInFlight = 0;
    var _scrubPrefetchTimes = [];
    var _scrubRateLimited = false;
    function _scrubThumbUrl(hour) {
      var d = dateInput && dateInput.value;
      if (!d) return null;
      var hh = String(hour).padStart(2, "0");
      return API_BASE + "/api/helioviewer_thumb?date=" +
        encodeURIComponent(d + "T" + hh + ":00:00Z") +
        "&wavelength=" + encodeURIComponent(state.wavelength || 171) +
        "&image_scale=12&size=256";
    }
    // MH-17 overlay: rings are DOM spans over the well, never drawn on the
    // print canvas; the toggle label says they are not printed.
    function _paintEventRings(well) {
      var box = document.getElementById("hekShowEvents");
      if (!well || !box || !box.checked) return;
      var rings = eventRings(_hekCurrentEvents);
      rings.forEach(function (r) {
        var ring = document.createElement("span");
        ring.className = "hek-event-ring";
        ring.style.left = r.left + "%";
        ring.style.top = r.top + "%";
        ring.title = r.title;
        well.appendChild(ring);
      });
    }
    function _scrubShowHour(hour) {
      var well = document.getElementById("hekTimeScrubWell");
      var url = _scrubThumbUrl(hour);
      if (!well || !url) return;
      var cached = _thumbCacheGet(url);
      if (cached) {
        well.classList.remove("is-loading");
        well.innerHTML = "";
        well.appendChild(cached.cloneNode(false));
        _paintEventRings(well);
        return;
      }
      well.classList.add("is-loading");
      var img = new Image();
      img.alt = "";
      img.onload = function () {
        _thumbCacheSet(url, img);
        well.classList.remove("is-loading");
        well.innerHTML = "";
        well.appendChild(img);
        _paintEventRings(well);
      };
      img.onerror = function () {
        well.classList.remove("is-loading");
        // Don't leave the PREVIOUS hour's Sun sitting under the new
        // hour's label; clear it and say why.
        well.innerHTML = '<span class="section-collapse-hint">No frame at this hour</span>';
      };
      img.src = url;
    }
    function _scrubPrefetchHour(hour) {
      if (_scrubRateLimited || hour < 0 || hour > 23) return;
      var url = _scrubThumbUrl(hour);
      if (!url || _thumbCacheGet(url) || _scrubPrefetchInFlight >= 2) return;
      var now = Date.now();
      _scrubPrefetchTimes = _scrubPrefetchTimes.filter(function (t) { return now - t < 60000; });
      if (_scrubPrefetchTimes.length >= 12) return;
      _scrubPrefetchTimes.push(now);
      _scrubPrefetchInFlight++;
      fetch(url).then(function (r) {
        _scrubPrefetchInFlight--;
        if (r.status === 429) {
          _scrubRateLimited = true;
          if (typeof showToast === "function") {
            showToast("Scrubbing too fast — pausing hour previews for a bit.", "error");
          }
          setTimeout(function () { _scrubRateLimited = false; }, 60000);
          return;
        }
        if (!r.ok) return null;
        return r.blob();
      }).then(function (blob) {
        if (!blob) return;
        var img = new Image();
        img.onload = function () { _thumbCacheSet(url, img); };
        img.src = URL.createObjectURL(blob);
      }).catch(function () { _scrubPrefetchInFlight = Math.max(0, _scrubPrefetchInFlight - 1); });
    }
    // MH-17: the day's ranked events (the tiles above) as ticks along the
    // scrubber. A tick click snaps the scrubber to that hour and picks that
    // event's tile, so the time set is the event's own minute.
    function _renderScrubTicks(scrub) {
      var strip = document.getElementById("hekTimeScrubTicks");
      if (!strip) return;
      strip.innerHTML = "";
      eventTicks(_hekCurrentEvents).forEach(function (t) {
        var tick = document.createElement("span");
        tick.className = "hek-time-scrub-tick" + (t.rank === 1 ? " is-top" : "");
        tick.style.left = t.pct + "%";
        tick.title = t.title;
        tick.addEventListener("click", function () {
          scrub.value = String(t.hour);
          _scrubShowHour(t.hour);
          var tile = hekTileGrid && hekTileGrid.querySelector('.hek-tile[data-hek-rank="' + t.rank + '"]');
          if (tile) _pickEventTile(tile);
        });
        strip.appendChild(tick);
      });
    }
    function _wireTimeScrubber() {
      var scrub = document.getElementById("hekTimeScrub");
      if (!scrub) return;
      _renderScrubTicks(scrub);
      var evBox = document.getElementById("hekShowEvents");
      if (evBox) evBox.addEventListener("change", function () {
        _scrubShowHour(parseInt(scrub.value, 10));
      });
      scrub.addEventListener("input", function () {
        var hour = parseInt(scrub.value, 10);
        clearTimeout(_scrubDebounceTimer);
        _scrubDebounceTimer = setTimeout(function () {
          _scrubShowHour(hour);
          // A bare requestIdleCallback (no timeout) never fires on a page
          // that's continuously busy — this editor polls HQ generation
          // status while active, so genuine idle gaps can be rare. Cap
          // the wait so the ±1h prefetch still happens promptly.
          (window.requestIdleCallback || function (cb) { setTimeout(cb, 200); })(function () {
            _scrubPrefetchHour(hour - 1);
            _scrubPrefetchHour(hour + 1);
          }, { timeout: 2000 });
        }, 150);
      });
      scrub.addEventListener("change", function () {
        if (!timeInput) return;
        var hour = parseInt(scrub.value, 10);
        var hhmm = String(hour).padStart(2, "0") + ":00";
        timeInput.value = hhmm;
        timeInput.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }

    // Pick the thumb URL for a vibe CARD and tier. Falls back to the
    // Helioviewer JPG when the manifest doesn't have the slug yet
    // (i.e., warm hasn't been run).
    //
    // Tier semantics (all three render at HQ in the vibe card now that
    // warm_vibe_jpg_hq.py + the HQ Raw/RHEF warm have populated the
    // slug-level *_full / jpg_hq fields):
    //   "jpg"  — 1024² Helioviewer JPG (jpg_hq_url). Falls back to the
    //            primary event's 256² jpg_thumb_url, then to the live
    //            Helioviewer proxy.
    //   "raw"  — 4096² FITS-derived percentile-clipped PNG
    //            (raw_full_url). Falls back to 256² raw_thumb_url.
    //   "rhef" — 4096² Radial Histogram Equalization Filter applied to
    //            the Raw (rhef_full_url). Falls back to 256²
    //            rhef_thumb_url.
    function _vibeThumbUrl(slug, tier, fallbackArgs) {
      tier = tier || "raw";
      var entry = _vibeManifest && _vibeManifest[slug];
      if (entry) {
        // Prefer the small 256² THUMB for the card's immediate display so a
        // tier flip is instant and the grid never drifts out of sync with the
        // master toggle. The 13 MB *_full_url is huge — showing it directly
        // meant a card kept rendering its PREVIOUS tier for the seconds it took
        // to download. _setVibeThumb progressively upgrades the card to the
        // full-res version in the background once it's on screen.
        if (tier === "raw") {
          return entry.raw_thumb_url || entry.raw_full_url || null;
        }
        if (tier === "rhef") {
          return entry.rhef_thumb_url || entry.rhef_full_url || null;
        }
        if (tier === "jpg") {
          // Preview tier: use the fast 256² raw thumb (edge-static, ~55 KB)
          // with the sqrt stretch baked into the committed PNG. The old path
          // returned the 1024² jpg_hq (~1 MB × 11 cards ≈ 9 MB on the landing
          // critical path); the stretched thumb is visually equivalent at card
          // size and costs 14× less. jpg_hq is still produced by the warm
          // pipeline and used in the editor. (2026-07-24 landing-perf audit.)
          if (entry.raw_thumb_url) return entry.raw_thumb_url;
          if (entry.jpg_hq_url) return entry.jpg_hq_url;
          var ev1 = (entry.events || [])[0];
          if (ev1 && ev1.wavelengths) {
            var primaryWl = String(fallbackArgs && fallbackArgs.wl ? fallbackArgs.wl : "171");
            var w = ev1.wavelengths[primaryWl] ||
                    ev1.wavelengths[Object.keys(ev1.wavelengths)[0]];
            if (w && w.jpg_thumb_url) return w.jpg_thumb_url;
          }
        }
      }
      // fallbackArgs = {date, wl, time}. Build a Helioviewer thumb URL.
      if (!fallbackArgs || !fallbackArgs.date) return null;
      var iso = fallbackArgs.date + "T" + (fallbackArgs.time || "12:00") + ":00Z";
      return API_BASE + "/api/helioviewer_thumb?date=" +
        encodeURIComponent(iso) + "&wavelength=" + encodeURIComponent(fallbackArgs.wl || "171") +
        "&image_scale=12&size=256";
    }

    // Cached-wavelength-thumb index: pre-built (tier, date, time, wl) →
    // cached URL map from the manifest's per-event wavelength entries.
    // Populated when _loadVibeManifest resolves; loadWavelengthThumbnails
    // checks it before falling back to /api/helioviewer_thumb so the
    // 9 wavelength tiles per click hit /var/data instead of Helioviewer.
    //
    // Three tiers populated when present in the manifest:
    //   "jpg"  → jpg_thumb_url   (always populated after Phase A warm)
    //   "raw"  → raw_thumb_url   (populated by Phase C MQ warm)
    //   "rhef" → rhef_thumb_url  (populated by Phase C MQ warm)
    var _wlThumbCacheIndex = {};
    function _buildWlThumbCacheIndex() {
      _wlThumbCacheIndex = {};
      if (!_vibeManifest) return;
      // The manifest is FLAT per vibe slug — each entry pre-warms exactly one
      // (date, wavelength) with slug-level thumb URLs:
      //   { date, wavelength, jpg_thumb_url?, raw_thumb_url, rhef_thumb_url }
      // (The old nested events[].wavelengths[] shape is gone, which is why this
      // index was silently empty and every tier fell back to raw Helioviewer.)
      // Key by date + wavelength only: the picker's time-of-day generally
      // differs from the warmed frame's, and each date+wl has a single warmed
      // thumbnail, so ignoring time is correct here.
      Object.keys(_vibeManifest).forEach(function (slug) {
        var v = _vibeManifest[slug];
        if (!v || !v.date || v.wavelength == null) return;
        var k = v.date + "/" + v.wavelength;
        if (v.jpg_thumb_url)  _wlThumbCacheIndex["jpg/"  + k] = v.jpg_thumb_url;
        if (v.raw_thumb_url)  _wlThumbCacheIndex["raw/"  + k] = v.raw_thumb_url;
        if (v.rhef_thumb_url) _wlThumbCacheIndex["rhef/" + k] = v.rhef_thumb_url;
      });
    }
    // Tier-aware lookup. Tier defaults to the currently active master
    // toggle setting (state.vibeMasterTier); falls back through
    // rhef → raw → jpg if the requested tier isn't cached for this
    // combo, so the user always sees SOMETHING.
    function _cachedWavelengthThumb(dateStr, timeStr, wl, tier) {
      // timeStr is accepted for back-compat but ignored — the manifest keys
      // pre-warmed thumbnails by date + wavelength only (see the index above).
      if (!dateStr) return null;
      tier = tier || (state && state.vibeMasterTier) || "raw";
      var keyTail = dateStr + "/" + wl;
      var url = _wlThumbCacheIndex[tier + "/" + keyTail];
      if (url) return url;
      // Fallback ladder: requested tier missing, try in graceful order.
      var ladder = (tier === "rhef") ? ["raw", "jpg"]
                 : (tier === "raw")  ? ["jpg", "rhef"]
                 :                     ["raw", "rhef"];  // tier === "jpg"
      for (var i = 0; i < ladder.length; i++) {
        url = _wlThumbCacheIndex[ladder[i] + "/" + keyTail];
        if (url) return url;
      }
      return null;
    }
    // (The pre-Phase-B 2-arg form lives in git history at the parent of
    // this commit; the new 4-arg form is back-compat — `tier` is
    // optional and defaults to the current master toggle.)
    // Expose for the loadWavelengthThumbnails consumer.
    try { window.SolarArchive = window.SolarArchive || {};
          window.SolarArchive.cachedWavelengthThumb = _cachedWavelengthThumb;
    } catch (_e) {}

    // Swap a card's thumb image. Uses the URL → Image() LRU cache so a
    // toggle from RHEF → Raw → RHEF doesn't re-fetch each time.
    // Tag the JPG tier with a class so CSS can scale it 1.22× to match
    // the science (Raw/RHEF) plate scale. See .vibe-thumb img.is-jpg-tier
    // in solar-archive.css for the geometry justification.
    function _applyTierClass(imgEl, tier) {
      if (!imgEl) return;
      // Preview ("jpg") tier now renders the fast 256² raw thumb (see
      // _vibeThumbUrl) instead of the 1 MB jpg_hq. The raw thumb is the
      // native card FOV, so it needs NO 1.22× scale (that existed only to
      // reframe the wider jpg_hq). The sqrt display stretch is baked into the
      // committed raw_thumb.png files (build-time), so no display filter is
      // applied here — a runtime filter would double it. (2026-07-24.)
      imgEl.classList.remove("is-jpg-tier");
    }
    // Progressive quality upgrade: once a card is showing its fast 256² thumb
    // for `tier`, quietly load the full-res image and swap it in — but ONLY if
    // the card is still on that tier (guarded by data-vibe-upgrade-tier, which
    // a later tier change overwrites so a stale upgrade never clobbers the
    // current view). This keeps the grid instantly in sync (thumb) AND crisp
    // (full-res) without the multi-second raw→rhef lag of loading 13 MB inline.
    // BANDWIDTH: vibe cards intentionally STAY on the fast 256² thumbnail.
    // Upgrading each of the ~11 grid cards to its 13 MB full-res image
    // (raw_full/rhef_full) was the dominant egress — a single visit that
    // browsed + toggled pulled ~150–430 MB of full-res purely to render small
    // grid tiles. The full-res is loaded ONLY when a user actually SELECTS a
    // vibe to edit (_preloadVibeTiersIntoState in _activateVibe), where print
    // quality matters. Kept as a no-op so the display/wipe call sites (which
    // already show the correct-tier thumbnail, keeping the grid in sync) don't
    // need touching. Re-enable a MEDIUM-res (not full) upgrade here if the
    // thumbnails ever look too soft.
    function _upgradeCardToFull(_card, _tier) { /* no-op — see note above */ }
    // MH-13: with a product chosen first (hero "Pick a product") and no Sun
    // installed yet, each famous-moment card shows ITS Sun on that product.
    // drawProductMockup takes the card's image through opts.fallbackSrc, which
    // it consults only while state.originalImage is empty. The plain thumb stays
    // in the well (hidden), so the tier wipes keep working on it.
    function _vibeOnProduct(card) {
      try {
        var pid = state.selectedProduct;
        if (!pid || state.originalImage) return;
        var well = card.querySelector(".vibe-thumb");
        var img = well && well.querySelector("img:not(.vibe-thumb-overlay)");
        if (!img) return;
        var old = well.querySelector("canvas.vibe-product-canvas");
        if (old) old.parentNode.removeChild(old);
        var cv = document.createElement("canvas");
        cv.className = "vibe-product-canvas";
        cv.width = 160; cv.height = 160;
        cv.setAttribute("role", "img");
        cv.setAttribute("aria-label", (card.getAttribute("data-vibe-slug") || "Sun") + " on your chosen product");
        var paint = function () {
          try {
            drawProductMockup(cv.getContext("2d"), pid, 160, 160,
              getSelectedVariantForProduct(pid), { fallbackSrc: img });
            well.classList.add("on-product");
          } catch (_ePaint) { well.classList.remove("on-product"); }
        };
        well.appendChild(cv);
        if (img.complete && img.naturalWidth) paint();
        else img.addEventListener("load", paint, { once: true });
      } catch (_eVop) {}
    }
    function _setVibeThumb(card, url, tier) {
      var thumbWell = card.querySelector(".vibe-thumb");
      if (!thumbWell || !url) return;
      // A newer tier for this card supersedes any in-flight full-res upgrade.
      card.dataset.vibeUpgradeTier = tier;
      var cached = _thumbCacheGet(url);
      if (cached) {
        thumbWell.classList.remove("is-loading");
        thumbWell.innerHTML = "";
        // Clone the cached node so each well has its own DOM element.
        var c = cached.cloneNode(false);
        c.alt = "";
        _applyTierClass(c, tier);
        thumbWell.appendChild(c);
        _upgradeCardToFull(card, tier);
        _vibeOnProduct(card);
        return;
      }
      thumbWell.classList.add("is-loading");
      var img = new Image();
      img.alt = "";
      _applyTierClass(img, tier);
      img.onload = function () {
        thumbWell.classList.remove("is-loading");
        thumbWell.innerHTML = "";
        thumbWell.appendChild(img);
        _thumbCacheSet(url, img);
        _upgradeCardToFull(card, tier);
        _vibeOnProduct(card);
      };
      img.onerror = function () { thumbWell.classList.remove("is-loading"); };
      img.src = url;
    }

    // Radial-wipe transition: layer the new-tier image on top of the
    // current thumb with clip-path: circle(0%), animate to circle(150%).
    // Once the animation ends, swap the underlying image and remove the
    // overlay. Used by the master "Reveal filtered view" button so all
    // six cards transition Raw → RHEF dramatically and simultaneously.
    function _runTierWipe(card, toTier) {
      return new Promise(function (resolve) {
        var slug = card.getAttribute("data-vibe-slug");
        if (!slug || slug === "birthday") return resolve();
        var thumbWell = card.querySelector(".vibe-thumb");
        if (!thumbWell) return resolve();
        var url = _vibeThumbUrl(slug, toTier, {
          date: card.getAttribute("data-vibe-date") || "",
          wl:   card.getAttribute("data-vibe-wl") || "171",
          time: card.getAttribute("data-vibe-time") || "12:00",
        });
        if (!url) return resolve();
        // Race-guard: stamp this card's WIPE INTENT to the new target.
        // If a newer wipe lands while this one is in flight, both the
        // image-load handler and the `done` handler below check
        // dataset.wipeTargetTier and bail out if it no longer matches
        // ours. Without this guard, rapid toggle clicks let multiple
        // wipes overlap on the same card — whichever animation finishes
        // LAST wins the visual state, which may not be the user's most
        // recent choice. Also prune any in-flight overlay from a prior
        // wipe so we don't stack stale animations.
        card.dataset.wipeTargetTier = toTier;
        thumbWell.querySelectorAll(".vibe-thumb-overlay").forEach(function (el) {
          el.remove();
        });
        var overlay = new Image();
        overlay.alt = "";
        overlay.className = "vibe-thumb-overlay";
        // Mirror _setVibeThumb: tag JPG tier so CSS scales it 1.22× to
        // match the science plate scale. The class survives the
        // overlay's class-strip below (only "is-wiping" and
        // "vibe-thumb-overlay" are removed at completion).
        _applyTierClass(overlay, toTier);
        overlay.onload = function () {
          // Abort if a newer wipe took over this card while our image
          // was loading.
          if (card.dataset.wipeTargetTier !== toTier) return resolve();
          thumbWell.appendChild(overlay);
          // Force a reflow so the starting clip-path value is committed
          // before we add the animation class.
          void overlay.offsetWidth;
          overlay.classList.add("is-wiping");
          var didDone = false;
          var done = function () {
            // Idempotency latch — `done` is called by BOTH the
            // animationend listener AND the 1.2s setTimeout fallback.
            // Without this guard the second call's
            // querySelector("img:not(.vibe-thumb-overlay)") matched the
            // just-promoted overlay (which had its class stripped on
            // the first call) and removed the only remaining image,
            // blanking the well.
            if (didDone) return;
            didDone = true;
            overlay.removeEventListener("animationend", done);
            // Race-guard: abort the promotion if a newer wipe is now
            // the card's intent — let THAT wipe own the final state.
            if (card.dataset.wipeTargetTier !== toTier) {
              try { overlay.remove(); } catch (_e) {}
              return resolve();
            }
            // Promote overlay to the permanent thumb image.
            var prev = thumbWell.querySelector("img:not(.vibe-thumb-overlay)");
            if (prev) prev.remove();
            overlay.classList.remove("is-wiping", "vibe-thumb-overlay");
            overlay.style.clipPath = "none";
            _thumbCacheSet(url, overlay);
            card.setAttribute("data-vibe-active-tier", toTier);
            // The wipe animates the fast 256² thumb; upgrade to full-res now.
            _upgradeCardToFull(card, toTier);
            // Update any per-card toggle UI if present (legacy path).
            card.querySelectorAll(".vibe-tier-btn").forEach(function (b) {
              var on = b.getAttribute("data-tier") === toTier;
              b.classList.toggle("is-active", on);
              b.setAttribute("aria-pressed", on ? "true" : "false");
            });
            resolve();
          };
          // Handle reduced-motion (animation may not fire animationend).
          if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
            setTimeout(done, 0);
          } else {
            overlay.addEventListener("animationend", done);
            // Safety: if animationend doesn't fire (e.g. tab hidden),
            // finish manually after 1.2 s.
            setTimeout(done, 1200);
          }
        };
        overlay.onerror = function () { resolve(); };
        overlay.src = url;
      });
    }

    function _wireVibeGrid() {
      var grid = document.querySelector(".vibe-grid");
      if (!grid) return;
      // (Recent-corona's dynamic today-2 date is gone; all 5 static
      // vibes have hardcoded dates now. The 6th is the birthday card.)
      // Birthday-input bounds come from the SAME source as the main
      // picker (/api/data_frontier). The old today-1 guess ignored JSOC's
      // multi-day ingest lag and let a beta tester pick an empty date;
      // _applyDataFrontier sets both, and seeds a conservative today-14
      // here for the window before it answers.
      var bdayInput = document.getElementById("vibeBirthdayInput");
      if (bdayInput && !bdayInput.max) {
        var maxD = new Date(); maxD.setUTCDate(maxD.getUTCDate() - 14);
        bdayInput.max = maxD.toISOString().slice(0, 10);
      }
      if (typeof _applyDataFrontier === "function") _applyDataFrontier();

      // Eager Helioviewer-JPG fallback for every card BEFORE the manifest
      // lands. The manifest fetch can take a few hundred ms on a cold load
      // and the friction audit found cards 4-11 showed empty placeholder
      // circles until then. With this pass, every card gets SOMETHING
      // immediately; the manifest-resolved path below upgrades to the
      // higher-quality cached Raw thumb when it returns.
      grid.querySelectorAll(".vibe-card[data-vibe-slug]").forEach(function (card) {
        var slug = card.getAttribute("data-vibe-slug");
        if (slug === "birthday") return;
        // Skip if a thumb already exists in the well (e.g. the manifest
        // loaded synchronously from cache).
        if (card.querySelector(".vibe-thumb img")) return;
        var date = card.getAttribute("data-vibe-date") || "";
        var wl = card.getAttribute("data-vibe-wl") || "171";
        var time = card.getAttribute("data-vibe-time") || "12:00";
        // _vibeThumbUrl with no manifest returns the live Helioviewer URL —
        // network-light, cached at the proxy after first hit.
        var url = _vibeThumbUrl(slug, "raw", { date: date, wl: wl, time: time });
        if (url) _setVibeThumb(card, url, "raw");
      });

      // Initial thumb load (manifest first, fall back to Helioviewer).
      // Cards START at the LOWEST tier (Preview/jpg) — the synced tier
      // ramp below steps the whole grid up to Filtered when the user
      // reaches the image-selection step.
      _loadVibeManifest().then(function () {
        var anyHasTiers = false;
        grid.querySelectorAll(".vibe-card[data-vibe-slug]").forEach(function (card) {
          var slug = card.getAttribute("data-vibe-slug");
          if (slug === "birthday") return;
          var entry = _vibeManifest && _vibeManifest[slug];
          var hasBoth = entry && entry.raw_thumb_url && entry.rhef_thumb_url;
          if (hasBoth) { card.classList.add("has-tiers"); anyHasTiers = true; }
          var date = card.getAttribute("data-vibe-date") || "";
          var wl = card.getAttribute("data-vibe-wl") || "171";
          var time = card.getAttribute("data-vibe-time") || "12:00";
          // Start at Preview. Fall back to Helioviewer JPG if manifest
          // absent. When the manifest IS absent and we get the JPG
          // fallback, we pass tier="raw" — the fallback is at 256² thumb
          // scale (not the 1024² HQ JPG that needs co-registration), so
          // the is-jpg-tier transform shouldn't apply.
          var url = _vibeThumbUrl(slug, "raw", { date: date, wl: wl, time: time });
          var tierTag = "raw";  // diptych: cards rest on Original, reveal to Filtered
          if (entry && !url) {
            url = _vibeThumbUrl(slug, "rhef", { date: date, wl: wl, time: time });
            tierTag = "rhef";
          }
          if (url) {
            _setVibeThumb(card, url, tierTag);
            card.setAttribute("data-vibe-active-tier", tierTag);
          }
        });
        // Reveal the master "Click here for the filtered view" CTA only
        // if at least one card has both tiers available (otherwise the
        // narrative would lie). When the warm hasn't run, cards just
        // show Raw (Helioviewer fallback) and no CTA appears.
        var cta = document.getElementById("vibeRevealCta");
        if (cta && anyHasTiers) cta.classList.remove("hidden");
        // The toggle is NOT hoisted any more. It used to be re-parented to
        // <body> so position:fixed could not be captured by a transformed
        // ancestor, but it no longer floats at all: it sits inline under the
        // section-1 headline, beside the cards it modifies. Hoisting it now
        // would tear it out of that section and strand it at the end of the
        // document. (This was the second of two hoist sites; the bootstrap one
        // is removed too.)
        // Commit the master toggle to the LOWEST tier to match the
        // just-painted cards. Gilly: "start them all at the lowest
        // tier, then step up to the higher tier every 2 seconds until
        // it reaches the highest, then stop, leaving the page with
        // all-synced tiers." The ramp itself runs on entry to the
        // image-selection step (or right now, if we're already there).
        state.vibeMasterTier = "raw";
        var masterToggleEl = document.getElementById("vibeMasterToggle");
        if (masterToggleEl) {
          masterToggleEl.querySelectorAll(".vibe-master-btn").forEach(function (b) {
            var on = b.getAttribute("data-tier") === "raw";
            b.classList.toggle("is-active", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
          });
        }
        if (state.currentStep === "image") _startVibeTierRamp();
        // Gilly's "for the vibe cards they should all be ready a priori"
        // — kick off background preload of every vibe's Raw + RHEF
        // tier the moment the manifest lands. By the time the user
        // clicks any vibe card the tier images are already in the
        // browser HTTP cache and state.rawBackendImage / state.rhefImage
        // resolve from _vibeTierImageCache without a network hit. ~22 MB
        // total, staggered + idle-deferred to avoid choking initial paint.
        if (typeof _backgroundPreloadAllVibeTiers === "function") {
          _backgroundPreloadAllVibeTiers();
        }
      });

      // Master "swap-all-cards" runner — used by both the initial
      // reveal click and the subsequent Preview/Original/Filtered toggle.
      // Returns a Promise that resolves AFTER every card's wipe finishes,
      // so the toggle can update its visual state only on success
      // (indicator-first: button reflects the actual rendered tier, not
      // an optimistic guess that may de-sync from a failed image load).
      function _wipeAllCards(toTier, staggerMs) {
        var cards = grid.querySelectorAll(".vibe-card.has-tiers");
        if (!cards.length) return Promise.resolve();
        // Default: 90ms cascade for manual pill clicks. The synced tier
        // ramp passes 0 so every card flips at the same instant.
        if (staggerMs == null) {
          staggerMs = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 90;
        }
        // Pre-stamp the wipe intent on every card BEFORE we start
        // staggering. If a previous wipe-batch's animations are still
        // mid-flight, their onload / done handlers will see the new
        // intent and bail out (per the race-guard in _runTierWipe),
        // so they won't promote stale overlays after our new wipe
        // commits. Without this pre-stamp, the only thing updating
        // wipeTargetTier is _runTierWipe itself — which is delayed
        // by `i * staggerMs` for later cards.
        cards.forEach(function (card) {
          card.dataset.wipeTargetTier = toTier;
        });
        var ps = [];
        cards.forEach(function (card, i) {
          if (card.getAttribute("data-vibe-active-tier") === toTier) return;
          ps.push(new Promise(function (resolve) {
            setTimeout(function () {
              try { _runTierWipe(card, toTier).then(resolve, resolve); }
              catch (_e) { resolve(); }
            }, i * staggerMs);
          }));
        });
        return Promise.all(ps);
      }

      // Swap the product-picker source image to the active vibe's URL at
      // the new tier. Uses the manifest's per-slug *_full / jpg_hq fields
      // (populated by the warm scripts). Idempotent + safe to call when
      // no vibe is active — bails out without side-effects.
      function _swapProductSourceForTier(toTier) {
        if (!state.activeVibeSlug || state.activeVibeSlug === "birthday") return;
        var url = _vibeThumbUrl(state.activeVibeSlug, toTier, {
          date: dateInput ? dateInput.value : "",
          wl:   state.wavelength,
          time: timeInput ? timeInput.value : "",
        });
        if (!url) return;
        // Re-key the source image so consumers (renderCanvas → product
        // mockups) read the new pixels. CrossOrigin to allow toDataURL.
        var img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = function () {
          state.originalImage = img;
          if (typeof renderCanvas === "function") renderCanvas();
          if (typeof renderProducts === "function") renderProducts();
        };
        img.onerror = function () {
          // Toggle stays where it was; the wipe promise still resolves
          // for the vibe cards (visual state shouldn't lie about cards).
          showToast && showToast("Couldn't load " + toTier + " image", "error");
        };
        img.src = url;
      }

      // Wire the master reveal — first click runs the cascade Raw → RHEF,
      // then swaps the pulsing button for the segmented Raw/RHEF pill.
      // Subsequent clicks on the pill swap all cards in sync.
      var revealBtn = document.getElementById("vibeRevealBtn");
      var revealCta = document.getElementById("vibeRevealCta");
      var masterToggle = document.getElementById("vibeMasterToggle");
      if (revealBtn && revealCta) {
        revealBtn.addEventListener("click", function () {
          revealBtn.disabled = true;
          _wipeAllCards("rhef");
          state.vibeMasterTier = "rhef";  // first reveal commits to RHEF
          // After the last wipe starts, swap the button for the pill.
          var cardCount = grid.querySelectorAll(".vibe-card.has-tiers").length;
          var fadeDelay = (cardCount * 90) + 200;
          setTimeout(function () {
            revealBtn.classList.add("hidden");
            if (masterToggle) masterToggle.classList.remove("hidden");
            // Reload wavelength tiles in RHEF if any are visible.
            if (typeof loadWavelengthThumbnails === "function") {
              try { lastThumbDate = ""; } catch (_e) {}
              loadWavelengthThumbnails();
            }
          }, fadeDelay);
        });
      }
      // Indicator-first tier request, shared by the pill click handler
      // and the synced auto-ramp below. Per the design note in the
      // index.html toggle markup: a TIER REQUEST starts the wipes, and
      // the pill's visual state (.is-active / aria-pressed) only commits
      // once the wipe + image-load completes. If the load fails, we
      // revert. This prevents the toggle from lying about what the user
      // is actually looking at.
      // opts.stagger    — per-card cascade delay override (ramp uses 0 so
      //                   every card flips at the same instant).
      // opts.skipThumbs — skip the wavelength-tile reload (the ramp
      //                   reloads them once, at its final tier, not 3×).
      // opts.force      — run even when tier === state.vibeMasterTier
      //                   (ramp step 1 repaints stray cards to Preview).
      function _requestMasterTier(tier, opts) {
        opts = opts || {};
        if (!masterToggle) return Promise.resolve();
        var btn = masterToggle.querySelector('.vibe-master-btn[data-tier="' + tier + '"]');
        if (tier === state.vibeMasterTier && !opts.force) return Promise.resolve();
        // Already a request in flight? Coalesce — newest target wins.
        // (We don't queue; if the user clicks A then C while A is
        // wiping, we abandon A and chase C.)
        // STRESS-006: clear stale is-pending-target from OTHER buttons
        // before tagging the new target — rapid clicking left multiple
        // pills carrying the pending-glow simultaneously, which the
        // friction agent called "muddled in-flight visual".
        masterToggle.querySelectorAll(".vibe-master-btn.is-pending-target").forEach(function (b) {
          if (b !== btn) b.classList.remove("is-pending-target");
        });
        masterToggle.dataset.pendingTier = tier;
        masterToggle.classList.add("is-pending");
        if (btn) btn.classList.add("is-pending-target");
        // Stamp the new tier on state so URL-resolving consumers
        // (_cachedWavelengthThumb, _vibeThumbUrl) read the in-flight
        // target. The visual button state DOES NOT change yet.
        state.vibeMasterTier = tier;
        var wipePromise = _wipeAllCards(tier, opts.stagger);
        _swapProductSourceForTier(tier);
        if (!opts.skipThumbs && typeof loadWavelengthThumbnails === "function") {
          try { lastThumbDate = ""; } catch (_e) {}
          loadWavelengthThumbnails();
        }
        return wipePromise.then(function () {
          // Race-guard: if a newer request landed while we were waiting,
          // let THAT one own the commit. We bail here so the toggle
          // doesn't briefly settle on this tier before flipping again.
          if (masterToggle.dataset.pendingTier !== tier) return;
          masterToggle.classList.remove("is-pending");
          delete masterToggle.dataset.pendingTier;
          masterToggle.querySelectorAll(".vibe-master-btn").forEach(function (b) {
            var on = b === btn;
            b.classList.toggle("is-active", on);
            b.classList.remove("is-pending-target");
            b.setAttribute("aria-pressed", on ? "true" : "false");
          });
        });
      }
      if (masterToggle) {
        masterToggle.addEventListener("click", function (e) {
          var btn = e.target.closest(".vibe-master-btn");
          if (!btn) return;
          // Manual pick — the user owns the tier now; stop the auto-ramp.
          _cancelVibeTierRamp();
          _requestMasterTier(btn.getAttribute("data-tier"));
        });
      }
      // Initial master tier — cards paint at the lowest tier (Preview)
      // and the synced ramp steps the grid up on image-step entry.
      state.vibeMasterTier = state.vibeMasterTier || "raw";

      // ── Synced tier ramp ──────────────────────────────────────────
      // Gilly: "start them all at the lowest tier, then step up to the
      // higher tier every 2 seconds until it reaches the highest, then
      // stop, leaving the page with all-synced tiers." Runs on every
      // entry to the image-selection step. Each step flips EVERY card
      // at the same instant (stagger 0), stamps state.vibeMasterTier,
      // and commits the master pill — so the toggle, the cards, and the
      // wavelength tiles can never drift apart. A manual pill click or
      // opening a vibe card cancels the remaining steps.
      var _vibeRampTimers = [];
      var _vibeRampToken = 0;
      function _cancelVibeTierRamp() {
        _vibeRampToken++;
        _vibeRampTimers.forEach(function (t) { clearTimeout(t); });
        _vibeRampTimers = [];
      }
      function _startVibeTierRamp() {
        _cancelVibeTierRamp();
        var token = _vibeRampToken;
        // Diptych: cards rest on Original (raw), then reveal Filtered (rhef) —
        // no separate Preview step. Pin the toggle to Original first.
        var hasTiers = !!grid.querySelector(".vibe-card.has-tiers");
        _requestMasterTier("raw", { force: true, stagger: 0, skipThumbs: hasTiers });
        if (!hasTiers) return;
        _vibeRampTimers.push(setTimeout(function () {
          if (token !== _vibeRampToken) return;
          _requestMasterTier("rhef", { stagger: 0, skipThumbs: false });
        }, 2000));
      }
      // Run the ramp every time the user arrives at the image step;
      // kill it when they leave. (Cold loads land on step "product", so
      // the manifest handler above only paints the lowest tier and the
      // ramp fires on the product → image transition.)
      document.body.addEventListener("solar-archive:step-change", function (ev) {
        var to = ev && ev.detail && ev.detail.to;
        if (to === "image") _startVibeTierRamp();
        else _cancelVibeTierRamp();
      });

      // Per-card click delegate. The per-card Raw/RHEF toggle was
      // removed in favour of a single master toggle at the section
      // top; this listener only handles the info-popover button + the
      // main vibe-open card click now.
      grid.addEventListener("click", function (e) {
        // Info-button — toggle the attribution popover.
        var infoBtn = e.target.closest(".vibe-info-btn");
        if (infoBtn) {
          e.stopPropagation();
          var ccard = infoBtn.closest(".vibe-card");
          _toggleVibeInfo(ccard, infoBtn);
          return;
        }
        // Anything else inside the popover (close button or link).
        var infoClose = e.target.closest(".vibe-info-close");
        if (infoClose) {
          e.stopPropagation();
          var pop = infoClose.closest(".vibe-info-popover");
          if (pop) pop.classList.add("hidden");
          return;
        }
        // Main "open" click — the .vibe-open button is the canonical
        // semantic target (focusable + screen-reader labelled), but a
        // mouse user clicking on the dominant card image / surrounding
        // chrome expects the same behaviour. Fall back to ANY click
        // inside .vibe-card that's outside the dedicated controls
        // (info button + popover were already handled above; birthday
        // input gets its own change handler below). This was filed by
        // the beta-testing crew: clicking the card frame edges did
        // nothing because the handler was scoped to .vibe-open only.
        var openBtn = e.target.closest(".vibe-open");
        var card2 = openBtn ? openBtn.closest(".vibe-card") : e.target.closest(".vibe-card");
        if (!card2) return;
        // Ignore clicks inside the info-popover region itself (the
        // popover may overlay part of the card; we don't want a stray
        // miss to launch the editor flow).
        if (e.target.closest(".vibe-info-popover")) return;
        // The birthday card has its own date/time inputs + submit button —
        // NOTHING inside it should auto-open the editor; only its submit
        // handler activates. (Users reported the render firing before they
        // finished filling the fields.)
        if (e.target.closest(".vibe-card-birthday")) return;
        // Card open ends the browsing phase — stop the auto-ramp so a
        // pending step can't swap the product source mid-editor-install.
        _cancelVibeTierRamp();
        _activateVibe(card2);
      });

      // Birthday-card date input — change-event-triggered, no submit button.
      if (bdayInput) {
        // Inline range-validation message lives in the same card; lazily
        // created so it doesn't clutter the markup until needed.
        function _bdayShowRangeError(picked) {
          var card = bdayInput.closest(".vibe-card");
          if (!card) return;
          var msg = card.querySelector(".vibe-birthday-range-error");
          if (!msg) {
            msg = document.createElement("div");
            msg.className = "vibe-birthday-range-error";
            msg.setAttribute("role", "alert");
            msg.style.cssText = "margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(255,179,71,0.10);border:1px solid rgba(255,179,71,0.35);color:var(--accent-corona,#ffb347);font-size:0.82rem;line-height:1.35;";
            bdayInput.parentNode.appendChild(msg);
          }
          // Two different out-of-range cases, two different explanations.
          // The old copy only described the 2010 floor, so a too-recent
          // pick (inside JSOC's multi-day ingest lag) got told about a
          // launch date in 2010 — confusing, and the case a beta tester
          // actually hit.
          var tooRecent = !!(bdayInput.max && picked && picked > bdayInput.max);
          var snapTo = tooRecent ? bdayInput.max : bdayInput.min;
          msg.innerHTML =
            (tooRecent
              ? 'The observatory’s archive runs a few days behind, so the newest images we can print are from <strong>' +
                bdayInput.max + '</strong>. '
              : 'SDO/AIA launched May 15, 2010 — earlier dates have no imagery. ') +
            'Try a date between <strong>' + bdayInput.min + '</strong> and ' +
            '<strong>' + bdayInput.max + '</strong>. ' +
            '<button type="button" class="vibe-birthday-range-fallback" ' +
            'style="margin-left:6px;background:transparent;border:0;color:var(--accent-corona,#ffb347);text-decoration:underline;cursor:pointer;font:inherit;">' +
            (tooRecent ? 'Use latest available (' : 'Use earliest available (') + snapTo + ')</button>';
          var fb = msg.querySelector(".vibe-birthday-range-fallback");
          if (fb) {
            fb.addEventListener("click", function () {
              bdayInput.value = snapTo;
              bdayInput.dispatchEvent(new Event("change", { bubbles: true }));
            });
          }
        }
        function _bdayClearRangeError() {
          var card = bdayInput.closest(".vibe-card");
          if (!card) return;
          var msg = card.querySelector(".vibe-birthday-range-error");
          if (msg && msg.parentNode) msg.parentNode.removeChild(msg);
        }
        var bdayTimeInput = document.getElementById("vibeBirthdayTime");
        var bdaySubmitBtn = document.getElementById("vibeBirthdaySubmit");

        // Date change only VALIDATES the range now — it no longer fires the
        // render. The render is submit-only (users couldn't fill the fields
        // before the old change-handler auto-triggered the background fetch).
        bdayInput.addEventListener("change", function () {
          if (!bdayInput.value) { _bdayClearRangeError(); return; }
          var picked = bdayInput.value;
          if ((bdayInput.min && picked < bdayInput.min) ||
              (bdayInput.max && picked > bdayInput.max)) {
            _bdayShowRangeError(picked);
          } else {
            _bdayClearRangeError();
          }
        });

        // The ONLY trigger: submit button (or Enter in either field).
        function _bdaySubmit() {
          var picked = bdayInput.value;
          if (!picked) {
            _bdayShowRangeError(picked);
            try { bdayInput.focus(); } catch (_e) {}
            return;
          }
          if ((bdayInput.min && picked < bdayInput.min) ||
              (bdayInput.max && picked > bdayInput.max)) {
            _bdayShowRangeError(picked);
            return;
          }
          _bdayClearRangeError();
          // Explicit UTC time if the user set one; blank → let HEK/noon decide.
          var t = bdayTimeInput && bdayTimeInput.value ? bdayTimeInput.value.trim() : "";
          var card = bdayInput.closest(".vibe-card");
          card.setAttribute("data-vibe-date", picked);
          card.setAttribute("data-vibe-time", t);  // "" → HEK auto-fill / noon
          card.setAttribute("data-vibe-wl", "");    // let HEK suggest
          _cancelVibeTierRamp();
          // Show the Sun once HEK names the day's best moment, instead of
          // stranding the user in the "(optional)" fine-tune panel.
          _armAutoSun();
          _activateVibe(card, { fromBirthday: true });
        }
        if (bdaySubmitBtn) bdaySubmitBtn.addEventListener("click", _bdaySubmit);
        function _bdayEnter(e) { if (e.key === "Enter") { e.preventDefault(); _bdaySubmit(); } }
        bdayInput.addEventListener("keydown", _bdayEnter);
        if (bdayTimeInput) bdayTimeInput.addEventListener("keydown", _bdayEnter);
      }
    }

    // STRESS-001: preload the vibe's pre-warmed Raw + RHEF manifest
    // URLs into state.rawBackendImage and state.rhefImage so the
    // editor's Quality timeline auto-advances past "Loading…".
    //
    // Two-level cache: _vibeTierImageCache (this module) holds the
    // Image objects keyed by slug+tier so any back-to-the-same-vibe
    // hop is instant. state.rawBackendImage / state.rhefImage are the
    // single canonical refs the renderCanvas + timeline read from.
    var _vibeTierImageCache = Object.create(null);
    // In-flight tier downloads, keyed like the cache (slug:tier). Lets a
    // second _preloadVibeTiersIntoState call for the same slug (e.g.
    // _activateVibe at click time, then _installPreviewImage re-installing
    // after its state reset) piggyback on the first call's download instead
    // of spawning a duplicate multi-MB fetch.
    var _vibeTierInflight = Object.create(null);
    function _preloadVibeTiersIntoState(slug) {
      if (!slug || slug === "birthday") return;
      var entry = _vibeManifest && _vibeManifest[slug];
      if (!entry) return;
      // Reset to the cached versions immediately so the timeline UI
      // flips to "ready" instantly when re-entering a previously-
      // visited vibe. Falls through to the network preload if a
      // tier isn't cached yet.
      var cachedRaw  = _vibeTierImageCache[slug + ":raw"];
      var cachedRhef = _vibeTierImageCache[slug + ":rhef"];
      var cachedHq   = _vibeTierImageCache[slug + ":hq"];
      state.rawBackendImage = cachedRaw || null;
      state.rhefImage = cachedRhef || null;
      // Hard-reset HQ state so a previous vibe's HQ image doesn't bleed into
      // the new one. Option A: the "HQ Filtered" tier is the STACKED rHQ_2048
      // (clean corona), DISTINCT from the single-frame rhef_full "Filtered".
      // hqImageUrl points at the 4096 print source the checkout composites
      // onto. Falls back to rhef_full when a vibe hasn't been re-warmed with
      // the Option-A artifacts yet (so the HQ tier still lights up).
      state.hqFilterImage = null;
      state.hqReady = false;
      state.hqImageUrl = null;
      state.hqFormat = null;
      // Only a GENUINE stacked rHQ lights the HQ tier. The old fallback
      // (cachedRhef) made "HQ Filtered" byte-identical to "Filtered" for
      // vibes not yet re-warmed with Option-A artifacts — the owner's
      // "HQ vs Filtered are confusing" report (UX pass 2026-08-08). The
      // PRINT source (hqImageUrl) keeps its fallback: a same-image print
      // is fine, a same-image "upgrade" button is a lie.
      if (cachedHq && entry.rhq_2048_url) {
        state.hqFilterImage = cachedHq;
        state.hqFormat = "rhef";
        state.hqReady = true;
        state.hqImageUrl = entry.hq_4096_url || entry.rhef_full_url || null;
      }
      function _preload(url, tierKey, assign) {
        if (!url) return;
        if (_vibeTierImageCache[tierKey]) {
          // Already cached. Assign + announce ready, no network hit.
          try { assign(_vibeTierImageCache[tierKey]); } catch (_e) {}
          _onTierReady();
          return;
        }
        // Already downloading (a prior call for this slug is in flight) —
        // its onload does the same state assignment + ready announcement.
        if (_vibeTierInflight[tierKey]) return;
        var img = new Image();
        // No crossOrigin attribute: the asset is same-origin so CORS
        // headers are irrelevant. Setting it to "anonymous" required
        // explicit Access-Control-Allow-Origin headers from the
        // server, which Render's static-file route doesn't always
        // emit — that was the silent failure mode reported.
        img.onload = function () {
          delete _vibeTierInflight[tierKey];
          _vibeTierImageCache[tierKey] = img;
          // Only install into live editor state if this vibe is still
          // the active one — a late-landing tier from a previously
          // clicked vibe must not clobber the current vibe's images.
          if (state.activeVibeSlug !== slug) return;
          try { assign(img); } catch (_e) {}
          _onTierReady();
        };
        // Silent on error — JPG path still works. Clear the in-flight
        // marker so a later attempt isn't wedged out forever.
        img.onerror = function () { delete _vibeTierInflight[tierKey]; };
        _vibeTierInflight[tierKey] = img;
        img.src = url;
      }
      function _onTierReady() {
        // Re-render Quality timeline so the freshly-ready tier flips
        // from locked/loading to ready (or auto-advance picks it up).
        if (typeof maybeAutoAdvanceFilter === "function") {
          try { maybeAutoAdvanceFilter(); } catch (_e) {}
        } else if (typeof updateFilterTimelineUI === "function") {
          try { updateFilterTimelineUI(); } catch (_e) {}
        }
      }
      _preload(entry.raw_full_url,  slug + ":raw",  function (img) { state.rawBackendImage = img; });
      // "Filtered" (MQ) = the single-frame rhef_full. No longer aliased to HQ.
      _preload(entry.rhef_full_url, slug + ":rhef", function (img) { state.rhefImage = img; });
      // "HQ Filtered" = the STACKED rHQ_2048 (clean corona) — a genuinely
      // different, better image than Filtered. NO rhef_full fallback here
      // (see the aliasing note above): a vibe without Option-A artifacts
      // keeps the HQ tier locked rather than "upgrading" to the same image.
      // hqImageUrl → the 4096 print source that the checkout composites
      // the user's edits onto (loadImage handles WebP).
      if (entry.rhq_2048_url) _preload(entry.rhq_2048_url, slug + ":hq", function (img) {
        state.hqFilterImage = img;
        state.hqFormat = "rhef";
        state.hqReady = true;
        state.hqImageUrl = entry.hq_4096_url || entry.rhef_full_url;
      });
      // First-paint UI update reflecting any cached tiers we just
      // restored (above) AND the "loading" state for in-flight ones.
      if (typeof updateFilterTimelineUI === "function") {
        try { updateFilterTimelineUI(); } catch (_e) {}
      }
    }

    // Background preload of ALL 11 vibes' Raw + RHEF tiers, kicked off
    // once the manifest loads. By the time the user clicks ANY vibe
    // card, that vibe's tiers are likely already in the browser cache
    // → state.rawBackendImage / state.rhefImage resolve instantly.
    // Bandwidth: ~22 MB total (11 vibes × ~2 MB avg per tier on
    // gzipped PNGs from gamma-corrected warm output). Fires after a
    // brief idle so it doesn't compete with the initial paint.
    // Module-level abort controller for the background preload pass.
    // NEEDS-FIX (workflow wx5fi2brl, vibe-preload-no-abort): if the
    // user navigates away mid-preload, AbortController.abort() lets us
    // stop dragging bytes through their connection. Fetches that have
    // already started will short-circuit via .src = "" + setting an
    // image to load nothing. We also bail the staggered _tick loop.
    var _vibePreloadAbort = null;
    window.addEventListener("pagehide", function () {
      try { if (_vibePreloadAbort) _vibePreloadAbort.abort(); } catch (_e) {}
    });
    // LAUNCH-BLOCKER fix (workflow wx5fi2brl, vibe-grid-12mb-preload):
    // Before this change, every cold load fired 22 fetches × ~6 MB avg
    // (11 vibes × raw_full + rhef_full) = ~130 MB of egress before the
    // user clicked anything. Catastrophic on 3G/Save-Data.
    //
    // Now the background preload:
    //  - Skips entirely on Save-Data / slow-2g / 2g effective types
    //  - Skips entirely if the user is currently scrolling (likely
    //    moving on; don't waste their data)
    //  - Preloads ONLY the JPG-HQ + 256² thumbs by default (~1 MB total)
    //  - The full-tier preload is deferred to vibe-card hover/click via
    //    _preloadVibeTiersIntoState in _activateVibe — the user has
    //    expressed intent at that point.
    function _backgroundPreloadAllVibeTiers() {
      if (!_vibeManifest) return;
      // Save-Data / slow-connection skip — respect the Network Information
      // API where the browser supports it.
      try {
        var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (conn) {
          if (conn.saveData) return;
          var et = conn.effectiveType || "";
          if (et === "slow-2g" || et === "2g") return;
        }
      } catch (_e) {}
      // Fresh abort controller per preload run.
      try { _vibePreloadAbort = new AbortController(); }
      catch (_e) { _vibePreloadAbort = null; }
      var _preloadImgs = [];  // for explicit abort fallback in older browsers
      var slugs = Object.keys(_vibeManifest).filter(function (s) {
        return s !== "birthday";
      });
      var idx = 0;
      function _tick() {
        // Bail if the page was already navigated away from.
        if (_vibePreloadAbort && _vibePreloadAbort.signal.aborted) return;
        if (idx >= slugs.length) return;
        var slug = slugs[idx++];
        var entry = _vibeManifest[slug];
        if (!entry) return setTimeout(_tick, 0);
        // Preload ONLY the 256² thumbs. jpg_hq_url is ~800 KB–1 MB × 11 ≈
        // 9 MB and the cards default to the raw thumb, so preloading it on
        // landing bought nothing but bandwidth that starved the thumbnails
        // actually on screen. It now loads lazily when the user flips the
        // master toggle to JPG (or selects a vibe) — the "prices catch up"
        // principle applied to preloads. (2026-07-24 landing-perf audit.)
        ["raw_thumb_url", "rhef_thumb_url"].forEach(function (key) {
          var url = entry[key];
          if (!url) return;
          var img = new Image();
          // Older browsers without AbortController support: setting
          // .src = "" on a still-loading Image() halts the network
          // fetch on modern Chromium / Firefox; Safari is best-effort.
          _preloadImgs.push(img);
          if (_vibePreloadAbort) {
            _vibePreloadAbort.signal.addEventListener("abort", function () {
              try { img.src = ""; } catch (_e) {}
            });
          }
          // No-op on error: just means this tier won't be preloaded.
          img.src = url;
        });
        // Stagger so we don't saturate the connection at once.
        setTimeout(_tick, 300);
      }
      // Defer the start to next idle so initial paint isn't choked.
      (window.requestIdleCallback || function (cb) { setTimeout(cb, 800); })(_tick);
    }

    function _activateVibe(card, opts) {
      opts = opts || {};
      var date = card.getAttribute("data-vibe-date") || "";
      var wlRaw = card.getAttribute("data-vibe-wl");
      var wl = wlRaw ? parseInt(wlRaw, 10) : null;
      var time = card.getAttribute("data-vibe-time") || "";
      if (!date) return;
      // Visual confirmation that the click was received — testers reported
      // a multi-second pause with no feedback after tapping a vibe card.
      // Add a loading class so CSS can show a spinner + dim the card; the
      // class is cleared in _installPreviewImage once the source image
      // resolves (or on the error/abort paths in the preview pipeline).
      try {
        document.querySelectorAll('.vibe-card.is-loading').forEach(function (c) {
          c.classList.remove('is-loading');
        });
        card.classList.add('is-loading');
        // Backstop: clear after 12s no matter what so a stuck card can't
        // stay dimmed forever if the network image silently times out.
        // Guarded on still-is-loading: the normal success path clears the
        // class within a second or two (_installPreviewImage, above), so an
        // unconditional toast here fired a false "didn't load" error after
        // EVERY successful click, 12s later, once one was added (2026-08-16).
        setTimeout(function () {
          if (card.classList.contains('is-loading')) {
            card.classList.remove('is-loading');
            showToast("That one didn't load. Try again", "error");
          }
        }, 12000);
      } catch (_e) {}
      state.isDefaultActive = false;
      // Track which slug is active so the master toggle can swap the
      // product-mockup source image between tiers (jpg/raw/rhef) using
      // the manifest URL for that vibe. Birthday-card flow sets slug
      // to "birthday" — no manifest, mockups stay on the JPG path.
      state.activeVibeSlug = card.getAttribute("data-vibe-slug") || null;
      // STRESS-012: timestamp the vibe activation so the HQ-ready toast
      // can suppress itself if it would fire within ~1500 ms (during
      // which the user is still reading the "X Å loaded!" toast).
      state._lastVibeActivatedAt = Date.now();
      // STRESS-001: preload the vibe's pre-warmed Raw + RHEF manifest
      // URLs into state.rawBackendImage + state.rhefImage so the
      // editor's Quality timeline (jpg → raw → rhef → hq_rhef) can
      // auto-advance instead of sitting on "Loading…" indefinitely.
      // The Helioviewer JPG loads first (via loadHelioviewerPreview
      // below) and becomes state.jpgImage / state.originalImage; the
      // background pre-load of Raw + RHEF makes the timeline reflect
      // their availability without a per-product render trip to the
      // server. _filterIsReady reads these fields directly.
      _preloadVibeTiersIntoState(state.activeVibeSlug);
      // Dispatch date change first (resets latches and triggers HEK fetch).
      if (dateInput) {
        dateInput.value = date;
        dateInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
      // If this card carries a preset time, stamp it AFTER the date-change
      // latch-reset so the vibe-card's choice sticks. Birthday card has
      // no preset time — leave HEK to auto-fill the top pick.
      if (time) {
        _userTouchedTime = true;
        if (timeInput) {
          timeInput.value = time;
          timeInput.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      // If this card carries a preset wavelength, click that tile to
      // trigger the existing pipeline. If not (birthday card), the user
      // picks a wavelength manually after the HEK suggestion fires.
      // Scroll first, THEN fire the wavelength-tile click.
      //
      // Tap-a-vibe-card was visually a no-op on prod because the order
      // was inverted: a smooth `scrollIntoView` launched, then 50 ms
      // later wlTile.click() called loadHelioviewerPreview which
      // un-hid #productSection — and that mid-flight DOM mutation
      // CANCELS the running smooth scroll, leaving scrollY at 0. From
      // the user's seat: state changed correctly under the hood but
      // the page didn't move. No console error, no clue.
      //
      // Fix: snap-scroll (behavior:"auto") completes synchronously
      // before the wavelength-tile click mutates the layout, so the
      // scroll lands at the right offset every time. Reduced-motion
      // users were already on "auto"; sighted users lose the gentle
      // glide but actually see the section they tapped into — net
      // win.
      // Two paths from here, gated by whether the vibe card carried a
      // preset wavelength:
      //   • Has wl  → skip step 1 (config) entirely and land on the
      //     product picker. The user already told us "this date,
      //     this wavelength" via the card; rebrowsing the HEK time
      //     options would be friction. Step 1 stays collapsed; the
      //     "Customize time & wavelength" CTA in step 2's header is
      //     the back-door for users who want to fine-tune.
      //   • No wl (= birthday card) → expand step 1, scroll to it,
      //     let the user pick a wavelength themselves. HEK auto-
      //     fills the top-pick time but the wavelength is theirs
      //     to choose.
      var configSection = document.getElementById("configSection") ||
                          (wlGrid && wlGrid.closest(".section"));
      var productSection = document.getElementById("productSection");
      if (wl) {
        // Vibe with preset wavelength: click the tile (this fires the
        // image-load pipeline) and scroll directly to products.
        _userTouchedWavelength = true;
        var wlTile = wlGrid && wlGrid.querySelector('.wl-card[data-wl="' + wl + '"]');
        if (wlTile) {
          // The wavelength click triggers its own scroll-to-products
          // via state.scrollToProductsOnLoad, so we don't suppress it.
          // We DO defer the click a tick so the date-change above has
          // a chance to settle in state.
          state.suppressNextProductScroll = true;  // we'll do our own scroll
          // Same commit latch as _fireAutoSun (see the long note there):
          // a curated vibe card already carries "this date, this
          // wavelength", so tapping it is a commit, not tuning. Without
          // the latch the tile handler sets state.holdImageStep = true and
          // _installPreviewImage's advance branches all fail, so the card
          // loaded an image but never offered the look bridge or moved the
          // visitor on.
          setTimeout(function () {
            _wlCommitting = true;
            state.holdImageStep = false;
            try { wlTile.click(); } finally { _wlCommitting = false; }
          }, 50);
        }
        // Explicit scroll to products. Snap-scroll (auto) lands
        // synchronously before downstream layout mutations (HEK
        // un-hide, product grid reveal) cancel a smooth scroll.
        if (productSection && !productSection.classList.contains("hidden")) {
          _scrollToEl(productSection, "start", true);
        } else {
          // Product section may still be .hidden if no image has
          // loaded yet — leave the auto-scroll-on-load latch and
          // let _installPreviewImage handle it when the image lands.
          state.scrollToProductsOnLoad = true;
        }
      } else {
        // Birthday-card flow: expand step 1, scroll to it, let the
        // user choose. HEK fills time, user picks wavelength.
        if (configSection) {
          configSection.classList.remove("section-collapsed");
          var toggle = document.getElementById("configSectionToggle");
          if (toggle) toggle.setAttribute("aria-expanded", "true");
          _scrollToEl(configSection, "start", true);
        }
        if (configSection) {
          setTimeout(function () {
            var target = hekTileGrid && hekTileGrid.querySelector('.hek-tile[role="radio"]') ||
                         document.getElementById("solarTime") ||
                         configSection;
            if (target && typeof target.focus === "function") {
              try { target.focus({ preventScroll: true }); } catch (_e) {}
            }
          }, _prefersReducedMotion() ? 50 : 400);
        }
      }
    }

    // Attribution popover content per slug. Light HTML kept inline; nothing
    // user-supplied so this is safe to insertAdjacentHTML.
    var _VIBE_INFO = {
      ar2192: {
        title: "AR 2192 — October 24, 2014",
        body: 'Active Region 2192 was the largest sunspot group since November 1990. ' +
              'Image: NASA/SDO/AIA 193 Å, ' + CITATIONS.SDO_ACK + ' Lemen et al. 2012 (Sol. Phys. 275, 17). ' +
              'RHEF tier: Gilly & Cranmer 2025 (Sol. Phys. 300, 174).'
      },
      x93_flare: {
        title: "X9.3 flare — September 6, 2017",
        body: 'Solar Cycle 24\'s largest X-ray flare. Peak GOES class X9.3 at 11:53 UTC. ' +
              'Shown at 211 Å (Fe XIV ~2 MK) rather than 131 Å, which saturates at flare peaks. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      mothers_day_storm: {
        title: "Mother's Day storm — May 10, 2024",
        body: 'G5 geomagnetic storm from active region 13664, the strongest since 2003. ' +
              'Image: NASA/SDO/AIA 193 Å, ' + CITATIONS.SDO_ACK + ' Lemen et al. 2012. ' +
              'RHEF tier: Gilly & Cranmer 2025.'
      },
      limb_x82_flare: {
        title: "Limb X8.2 flare — September 10, 2017",
        body: 'Off-limb X8.2 flare, four days after the X9.3 on the same active region (12673). ' +
              'The post-flare arcade off the limb is one of the most iconic images of the SDO era. ' +
              'Shown at 211 Å to avoid 131 Å saturation. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      monster_prominence: {
        title: "Monster prominence — August 31, 2012",
        body: 'Iconic prominence eruption captured in 304 Å He II — sometimes called the ' +
              '"Goes Out" CME. ' + CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      pre_x93_powderkeg: {
        title: "AR 12673 brewing — September 4, 2017",
        body: 'Active Region 12673 two days before its X9.3 flare. The hottest coronal loops ' +
              '(6 MK Fe XVIII) glow in 94 Å, foreshadowing what was coming. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      post_flare_arcade: {
        title: "Post-flare arcade — July 19, 2012",
        body: 'M7.7 limb event with the textbook post-flare arcade — magnetic loops reconnecting ' +
              'and cooling into the 131 Å Fe XXI band (~10 MK). One of the most-shared SDO ' +
              'images from cycle 24\'s rising phase. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      great_sympathetic_eruption: {
        title: "Great sympathetic eruption — August 1, 2010",
        body: 'Schrijver & Title (2011) called this "the great connected eruption" — a cascade ' +
              'of filament lifts and CMEs across the entire visible disk, linked by long-range ' +
              'magnetic connections. 171 Å reveals the warm-corona loop network that carried the cascade. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      ar13664_emergence: {
        title: "AR 13664 emerges — May 8, 2024",
        body: 'Active region 13664 two days before it caused the Mother\'s Day G5 geomagnetic ' +
              'storm. Shown at 335 Å (Fe XVI, ~2.5 MK) which catches the active-region core ' +
              'as it organized. ' + CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      x16_flare_ribbons: {
        title: "X1.6 flare ribbons — September 10, 2014",
        body: 'The X1.6 flare from AR 12158 with textbook two-ribbon structure in the ' +
              'chromospheric 1600 Å band. Flare ribbons trace footprints of the reconnection ' +
              'sheet where magnetic energy is released. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      },
      ar2192_photosphere: {
        title: "AR 2192 in deep UV — October 24, 2014",
        body: 'The same monster sunspot as the AR 2192 card, seen in 1700 Å (UV continuum from ' +
              'the temperature-minimum region, ~5000 K). Where 193 Å shows the corona above, ' +
              '1700 Å shows the photospheric sunspot itself. ' +
              CITATIONS.SDO_ACK + ' Lemen et al. 2012. RHEF tier: Gilly & Cranmer 2025.'
      }
    };
    function _toggleVibeInfo(card, btn) {
      if (!card) return;
      var existing = card.querySelector(".vibe-info-popover");
      if (existing) {
        existing.classList.toggle("hidden");
        return;
      }
      var slug = card.getAttribute("data-vibe-slug");
      var info = _VIBE_INFO[slug] || {
        title: "Image attribution",
        body: CITATIONS.SDO_ACK + ' Lemen et al. 2012.'
      };
      var pop = document.createElement("div");
      pop.className = "vibe-info-popover";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", info.title);
      pop.innerHTML =
        '<button type="button" class="vibe-info-close" aria-label="Close attribution">&times;</button>' +
        '<h4>' + escapeHtml(info.title) + '</h4>' +
        '<p>' + info.body + '</p>';  // body is template-controlled, not user input
      card.appendChild(pop);
    }
    _wireVibeGrid();

    // ── Shareable deep links: phase 2 (full hydration) ────────────
    // Runs once the vibe grid + date/wavelength/time inputs are wired, so it
    // can drive the exact same pipeline a real click would — this is the
    // SAME code path _bdaySubmit and a vibe-card click use, not a shadow
    // implementation of it. URL params win over the localStorage snapshot
    // restored later in bootstrap: a shared link must show the SENDER's
    // Sun, not the recipient's last session.
    // ── Handoff bridge (from the 3D experience) ───────────────────
    // Build the same Helioviewer thumb the wl tiles use, so the confirm screen
    // and summary chip show the sender's actual Sun.
    // AIA's native detector FOV: 4096px x 0.6"/px (lev1) = 2457.6" — the
    // SAME physical field of view the backend's own raw/filtered preview
    // shows (main.py's _generate_preview_sync block-reduces the FULL FITS
    // frame with no sub-crop, so its FOV is exactly this, regardless of
    // resolution tier). This thumb request has to target the same FOV or
    // the two images land at different plate scales and the limb doesn't
    // line up between them — very visible once "Help me compare" puts them
    // in the same frame with a shared edge (Gilly, 2026-08-18).
    var AIA_NATIVE_FOV_ARCSEC = 2457.6;
    function _handoffThumbUrl(dateStr, timeStr, wlNum, size) {
      var hh = (/^\d{2}:\d{2}$/.test(timeStr) ? timeStr : "12:00").slice(0, 2);
      var scale = Math.max(1, AIA_NATIVE_FOV_ARCSEC / size);
      return API_BASE + "/api/helioviewer_thumb?date=" +
        encodeURIComponent(dateStr + "T" + hh + ":00:00Z") +
        "&wavelength=" + encodeURIComponent(wlNum) +
        "&image_scale=" + scale + "&size=" + size;
    }
    function _fmtHandoffDate(dateStr) {
      try {
        return new Date(dateStr + "T12:00:00").toLocaleDateString(undefined,
          { year: "numeric", month: "long", day: "numeric" });
      } catch (_e) { return dateStr; }
    }
    // Focus trap currently installed on #confirmOverlay, or null. Module
    // scope because the dialog opens in _showHandoffConfirm but closes from
    // four places (pick, edit, Escape, the open-failed fallback), and every
    // one of them has to release the trap or its keydown handler outlives
    // the dialog and Tab stays captured on a page with no modal on it.
    var _handoffTrapRelease = null;
    function _releaseHandoffTrap() {
      if (!_handoffTrapRelease) return;
      try { _handoffTrapRelease(); } catch (_eRel) {}
      _handoffTrapRelease = null;
    }
    // Let the buyer change date/colour: drop the overlay and reveal config.
    // Also the dialog's Escape handler: this is what the visible "Change date
    // or color" button does, and Escape on a decision dialog is expected to
    // do what its cancel affordance does.
    function _editHandoffSun() {
      try {
        _releaseHandoffTrap();
        var ov = document.getElementById("confirmOverlay");
        if (ov) ov.hidden = true;
        document.body.classList.remove("handoff-confirm");
        if (typeof setStep === "function") setStep("image");
        var cfg = document.getElementById("configSection");
        if (cfg) {
          cfg.classList.remove("section-collapsed");
          var tog = document.getElementById("configSectionToggle");
          if (tog) tog.setAttribute("aria-expanded", "true");
          _scrollToEl(cfg, "start", true);
          // Land focus where this exit just scrolled to. The trap's release()
          // has restored focus to whatever was focused when the dialog opened,
          // which on a deep link from the film is <body> — so a keyboard user
          // was scrolled to the config section and then made to Tab there from
          // the top of the document (deploy panel, 2026-09-09).
          //
          // First VISIBLE control, not #solarDate: the classic controls-grid
          // is display:none in the birthday-card layout, and focus() on a
          // display:none element fails silently, which is exactly how this
          // would rot back to <body> without anyone noticing. The section
          // itself is the fallback, so there is always somewhere to land.
          var _land = _focusableInsideModal(cfg)[0];
          if (!_land) { cfg.setAttribute("tabindex", "-1"); _land = cfg; }
          try { _land.focus({ preventScroll: true }); } catch (_eD) {}
        }
      } catch (_e) {}
    }
    // Kick the RHEF render off HERE, at the handoff, and nowhere earlier.
    // This is the first moment intent is real: the visitor has left the film
    // and arrived at the store. Starting it during the 3D scroll would mean
    // rendering for everyone who merely looks, which is the same queue
    // pressure already timing HQ out at four minutes.
    // Returns BOTH tiers: generate_preview hands back preview_raw_url (the real
    // FITS frame) and preview_url (that same frame with RHEF applied). Once the
    // FITS is in hand the RHEF pass on a 1k frame is quick — the cost here is
    // fetching the file, not filtering it, and the synoptic path makes even
    // that about a second.
    function _warmBothPreviews(dateStr, timeStr, wlNum, onTier, onGiveUp) {
      var tries = 0;
      var wakeRetried = false;   // MH-12: one automatic retry after a cold start
      var settled = false;
      function settle() { if (!settled) { settled = true; _wakingEnd(); } }
      function giveUp() { settle(); if (typeof onGiveUp === "function") onGiveUp(); }
      _wakingBegin();
      function ask() {
        tries++;
        fetchWithTimeout(API_BASE + "/api/generate_preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ date: dateStr, time: timeStr || "12:00", wavelength: wlNum }),
        }, 90000).then(function (r) {
          var gw = gatewayError(r.status, r.headers.get("content-type"));
          if (gw) throw gw;
          return r.ok ? r.json() : null;
        }).then(function (j) {
          if (!j) { giveUp(); return; }
          if (j.preview_raw_url) onTier("raw", j.preview_raw_url);
          if (j.preview_url) onTier("rhef", j.preview_url);
          // 202 with nothing ready yet: it is generating in the background.
          // Poll a few times rather than leaving a panel pending forever.
          // Was 12 tries x 1.5s = 18s — live timing (2026-08-18) showed the
          // real pipeline (JPG fetch + synoptic download + full RHEF filter)
          // routinely takes 20-25s even on the fast synoptic-archive path,
          // so this was giving up on renders that were seconds from landing.
          // 20 x 2s = 40s covers that with real margin.
          if (!j.preview_url) {
            if (tries < 20) setTimeout(ask, 2000);
            else giveUp();
          } else {
            settle();
          }
        }).catch(function (err) {
          // MH-12: a sleeping origin gets one retry once /api/health answers.
          if (!wakeRetried && !settled && isWakeFailure(err)) {
            wakeRetried = true;
            _wakingRetryBegin();
            _afterBackendAwake().then(function () { _wakingRetryEnd(); ask(); },
                                      function () { _wakingRetryEnd(); giveUp(); });
            return;
          }
          /* Original stays pickable; that is a complete answer */ giveUp();
        });
      }
      ask();
    }

    // Start a dimensional preview on intent rather than on sight: pointer or
    // keyboard focus anywhere on ITS card. Listeners are one-shot. Takes the
    // card explicitly (there are now two — Original-dimensional and
    // Enhanced-dimensional — and each arms only its own iframe).
    function dimIntent(card, start) {
      if (!card) return;
      var fire = function () {
        card.removeEventListener("pointerenter", fire);
        card.removeEventListener("focus", fire);
        start();
      };
      card.addEventListener("pointerenter", fire, { once: true });
      card.addEventListener("focus", fire, { once: true });
    }

    // opts.afterPick: what to do once the visitor picks a look. Defaults to
    // the original 3D-experience-handoff behavior (land on the product
    // grid). The two direct-pick commit points in _installPreviewImage pass
    // their own continuation (commitImageChoice for the product-first
    // funnel, or nothing for the image-first one, which wants the default)
    // so the SAME decision screen serves every visitor, not just links
    // carrying a wl= param (2026-08-17, Gilly: "extend to everyone").
    function _showHandoffConfirm(dateStr, timeStr, wlNum, opts) {
      opts = opts || {};
      try {
        document.body.classList.add("fromHandoff");
        // Å, not nm: the provenance line two rows down already settled on
        // angstroms (the astronomer's convention for these channels), so
        // this line matched it instead of showing a second unit on the
        // same screen (copy-register pass, Tier 3, 2026-08-17).
        var dateHuman = _fmtHandoffDate(dateStr);
        var cMeta = document.getElementById("confirmMeta");
        if (cMeta) cMeta.textContent = dateHuman + "  ·  AIA " + wlNum + " Å";

        // Provenance line: names mission, instrument and wavelength, and
        // flags the false-colour convention, right by the two preview
        // images (contrast/honesty audit). 1600/1700 are AIA's UV
        // continuum channels, not EUV, so they get their own label.
        var cProv = document.getElementById("confirmProvenance");
        if (cProv) {
          var band = (wlNum === 1600 || wlNum === 1700) ? "ultraviolet" : "extreme-ultraviolet";
          cProv.textContent = "NASA SDO / AIA " + wlNum + " Å · " + band + " shown in false color";
        }

        // Original is instant AND final: it is the Helioviewer rendering,
        // which is exactly what the card's own caption promises ("the
        // standard rendering of the telescope data"). It used to be swapped
        // out for the backend's 384px linear FITS preview when that arrived,
        // which REPLACED a despiked, display-stretched image with a smaller
        // frame full of cosmic-ray speckle: a visible downgrade moments
        // after first paint (Gilly, live, 2026-08-15). Enhanced still swaps
        // in the real RHEF preview when it lands, because RHEF's character
        // is the thing being chosen.
        var rawImg = document.getElementById("confirmThumbRaw");
        var rhefImg = document.getElementById("confirmThumbRhef");
        var pending = document.getElementById("rhefPending");
        var rhefBtn = document.getElementById("chooseRhef");
        // 512, not 384: the cards render ~600px wide on desktop, and 512 is
        // the size the rest of the funnel already requests (edge-cache hit).
        // is-placeholder stays on the JPG for good — it gates OFF the sqrt
        // display filter that only the (now unused) linear FITS frame needed.
        var instant = _handoffThumbUrl(dateStr, timeStr, wlNum, 512);
        if (rawImg) { rawImg.src = instant; rawImg.classList.add("is-placeholder"); }
        if (rhefImg) { rhefImg.src = instant; }
        if (rhefBtn) rhefBtn.classList.add("is-pending");
        // "Help me compare" reopens closed each time the bridge opens for a
        // new Sun, seeded with the same instant frame on both sides until
        // the real RHEF tier lands below — mirrors the two cards exactly.
        var comparePending = document.getElementById("confirmComparePending");
        if (comparePending) comparePending.hidden = false;
        if (_confirmCompareSlider) {
          _confirmCompareSlider.deactivate();
          _confirmCompareSlider.setImages(instant, instant);
        }
        // Still warm BOTH tiers server-side: the editor downstream reuses
        // them, so the fetch is not wasted even though the raw card no
        // longer repaints from it.
        _warmBothPreviews(dateStr, timeStr, wlNum, function (tier, url) {
          if (tier === "rhef" && rhefImg) {
            rhefImg.src = url;
            if (pending && pending.parentNode) pending.remove();
            if (rhefBtn) rhefBtn.classList.remove("is-pending");
            if (comparePending) comparePending.hidden = true;
            if (_confirmCompareSlider) _confirmCompareSlider.setImages(instant, url);
          }
        }, function () {
          // Poll gave up: the pill was stuck on "Developing…" forever.
          // Say so, and un-pend the Enhanced card so it's pickable (it
          // just shows the same instant frame as Original at that point).
          if (pending) pending.textContent = "Enhanced isn't ready yet. Original is ready now.";
          if (rhefBtn) rhefBtn.classList.remove("is-pending");
          if (comparePending) comparePending.textContent = "Enhanced isn't ready yet — Original is ready now.";
        });

        // Dimensional previews: LIVE plate renders of this exact identity, one
        // per look, so each cell shows the real thing rather than a picture of
        // one. bare=1 keeps the experience's own chrome out of the frame;
        // sky=1+guide=1 puts the real stars AND constellation lines for this
        // date behind it, which is only honest now that the starfield is the
        // actual catalogue.
        //
        // The experience addresses wavelengths by INDEX, the store by
        // angstroms, so the two vocabularies have to be reconciled here. Keep
        // in sync with web3d/src/data/wavelengths.ts.
        var _EXP_CHANNELS = [94, 131, 171, 193, 211, 304, 335, 1600];
        var _chIdx = _EXP_CHANNELS.indexOf(parseInt(wlNum, 10));
        if (_chIdx < 0) _chIdx = 2; // 171: the channel the film itself opens on

        // The Dimensional row's sky switches. Each maps to one layer the
        // experience understands (see the per-layer block in web3d App.tsx);
        // they are written into the plate query so the preview shows exactly
        // the sky being ordered, and they ride along on Submit.
        var _SKY_CHIPS = [
          ["skyStars", "stars"],
          ["skyCon", "con"],
          ["skyArt", "art"],
          ["skyLabels", "labels"],
          ["skyPlanets", "planets"],
          ["skyGrid", "grid"],
        ];
        var incomingSky = new URLSearchParams(window.location.search);
        _SKY_CHIPS.forEach(function (pair) {
          var value = incomingSky.get(pair[1]);
          var el = document.getElementById(pair[0]);
          if (el && value !== null) el.checked = value === "1" || value === "true";
        });
        function _skyQuery() {
          // Every layer is stated EXPLICITLY, on or off. Sending only the
          // switched-on ones would let the experience's own defaults fill in
          // the rest, so unticking a box would appear to do nothing.
          return _SKY_CHIPS.map(function (pair) {
            var el = document.getElementById(pair[0]);
            return "&" + pair[1] + "=" + (el && el.checked ? "1" : "0");
          }).join("");
        }

        // One helper wires a look ("raw"|"rhef") to its own frame + card, so
        // the two Dimensional cells are symmetric rather than one being the
        // "real" one and the other bolted on.
        function _wireDimensionalCell(look, frameId, cardId) {
          var frame = document.getElementById(frameId);
          var card = document.getElementById(cardId);
          if (!frame) return;
          var q = "?plate=1&bare=1&guide=1&look=" + look +
                  "&d=" + encodeURIComponent(dateStr) +
                  "&t=" + encodeURIComponent(timeStr || "12:00") +
                  "&ch=" + _chIdx + _skyQuery();
          // only (re)load when the identity actually changed — an iframe reload
          // restarts a WebGL context and refetches the RHEF frames
          if (frame.getAttribute("data-q") === q) return;
          frame.setAttribute("data-q", q);
          // DEFERRED, deliberately. This bridge is the conversion decision, and
          // each plate pulls the whole 3D bundle (three + r3f, ~300 KB gzipped)
          // plus its own frame fetch. Loading either immediately would put a
          // preview of the row nobody can order yet in front of the row that
          // can. Each starts on intent — hover or keyboard focus on ITS OWN
          // card — or after the primary decision has had a few seconds of
          // clear air, whichever comes first.
          // The skeleton that stands in for the plate until it has painted.
          // Three states: idle (waiting to be asked for), loading (bundle +
          // frames in flight), ready (fade out). Without it the two cells were
          // simply black squares for the first several seconds, which reads as
          // two broken images rather than as a preview waiting on intent
          // (audit in Chrome, 2026-08-26).
          var skel = frame.parentElement
            ? frame.parentElement.querySelector(".plate-skel")
            : null;
          var skelText = skel ? skel.querySelector(".plate-skel-text") : null;
          function _skel(state, text) {
            if (!skel) return;
            skel.setAttribute("data-state", state);
            if (skelText && text) skelText.textContent = text;
          }
          _skel("idle", "Hover to build in 3D");
          clearInterval(frame._skelPoll);

          // Exposed on the frame so the sky-toggle reload path below can run
          // the same state machine: it re-sets .src directly (bypassing
          // _armPlate, which refuses to touch an already-armed frame), and
          // without this a reload left the previous plate's finished skeleton
          // in place while a fresh WebGL context booted behind it.
          frame._skelWatch = function () {
            _skel("loading", "Building your Sun in 3D…");
            // WHEN is it actually ready?
            //
            // Not frame.onload: that fires when the document loads, seconds
            // before three.js has booted and the SDO frame has arrived, so
            // hiding the skeleton there would just swap it for a black square.
            // The plate runs with ?plate=1, which deliberately exposes
            // window.__store even in production builds (see web3d store.ts —
            // render-plate.mjs depends on the same handle), and the iframe is
            // same-origin, so the honest signal is the plate's own texStatus.
            //
            // Capped, and it gives up gracefully: on a cross-origin throw, a
            // missing handle or a slow render the skeleton clears anyway at
            // the deadline rather than spinning forever over a plate that may
            // well have painted.
            var waited = 0;
            clearInterval(frame._skelPoll);
            frame._skelPoll = setInterval(function () {
              waited += 250;
              var done = false;
              try {
                var st = frame.contentWindow && frame.contentWindow.__store;
                if (st && st.getState().texStatus === "ready") done = true;
              } catch (_e) { done = waited >= 6000; }
              if (done || waited >= 25000) {
                clearInterval(frame._skelPoll);
                _skel("ready");
              }
            }, 250);
          };

          var _armPlate = function () {
            if (frame.src) return;
            frame.src = "/experience/" + frame.getAttribute("data-q");
            frame._skelWatch();
          };
          dimIntent(card, _armPlate);
          clearTimeout(frame._plateTimer);
          frame._plateTimer = setTimeout(_armPlate, 4500);
        }
        function _wireDimensionalCells() {
          _wireDimensionalCell("raw", "confirmPlateFrameRaw", "chooseDimensionalRaw");
          _wireDimensionalCell("rhef", "confirmPlateFrameRhef", "chooseDimensionalRhef");
        }
        _wireDimensionalCells();
        var _skyPanel = document.getElementById("handoffSky");
        if (_skyPanel) _skyPanel.hidden = false;
        // Debounced, and only frames that have ALREADY loaded get reloaded.
        // Each reload tears down and rebuilds a WebGL context and refetches
        // the frame, so reacting to every click of a six-box panel would make
        // the panel feel like it was fighting the visitor. 450ms is long
        // enough to collect a run of ticks and short enough to still read as
        // a response to the last one.
        var _skyTimer = 0;
        _SKY_CHIPS.forEach(function (pair) {
          var el = document.getElementById(pair[0]);
          if (!el || el._skyWired) return;
          el._skyWired = true;
          el.addEventListener("change", function () {
            clearTimeout(_skyTimer);
            _skyTimer = setTimeout(function () {
              ["confirmPlateFrameRaw", "confirmPlateFrameRhef"].forEach(function (id) {
                var f = document.getElementById(id);
                // data-q is cleared so _wireDimensionalCell sees a changed
                // identity; src is only re-set for a frame that was already
                // showing something, so an un-armed cell stays deferred.
                if (!f) return;
                f._wasArmed = !!f.src;
                f.removeAttribute("data-q");
              });
              _wireDimensionalCells();
              ["confirmPlateFrameRaw", "confirmPlateFrameRhef"].forEach(function (id) {
                var f = document.getElementById(id);
                if (f && f._wasArmed) {
                  f.src = "/experience/" + f.getAttribute("data-q");
                  if (f._skelWatch) f._skelWatch();
                }
              });
            }, 450);
          });
        });

        // Opens the full film for a Dimensional selection, standing in for the
        // order that cannot yet be placed. Called from the Submit handler
        // below, not from a click on the cell itself — selecting a Dimensional
        // cell only highlights it now; Submit is what acts on the selection.
        function _openDimensionalExperience(look) {
          try {
            // `at=1` lands on the "surface" beat, where the Sun is presented
            // dimensionally, rather than at frame one asking them to scroll
            // back to the thing they just chose.
            var q = "?d=" + encodeURIComponent(dateStr) +
                    "&t=" + encodeURIComponent(timeStr || "12:00") +
                    "&ch=" + _chIdx + "&guide=1&look=" + look + "&at=1" + _skyQuery();
            window.open("/experience/" + q, "_blank", "noopener");
          } catch (_e) {}
        }

        var chip = document.getElementById("sunSummaryChip");
        var chT = document.getElementById("chipThumb");
        var chM = document.getElementById("chipMeta");
        if (chT) chT.src = _handoffThumbUrl(dateStr, timeStr, wlNum, 96);
        // wlNum + " Å" (was the "nm" var deleted by the Å-unification edit
        // above, which missed this second use — a silent ReferenceError here
        // was aborting the whole function before it ever reached `ov.hidden
        // = false` below, so the confirm bridge never showed. Live bug,
        // caught and fixed same night, 2026-08-17.)
        if (chM) chM.textContent = wlNum + " Å · " + dateStr;
        if (chip) { chip.hidden = false; chip.onclick = _editHandoffSun; }

        var ov = document.getElementById("confirmOverlay");
        if (ov) ov.hidden = false;
        document.body.classList.add("handoff-confirm");
        // Move focus into the dialog. Without this the bridge was a purely
        // visual event: a screen-reader user pressed the primary CTA and
        // nothing was announced, nothing new was focusable, and the flow
        // looked dead (persona panel, 2026-08-18). Focusing the dialog makes
        // the assistive tech read its label + description, and keeps the
        // next Tab on the two choice buttons rather than back at the top of
        // the document. Deferred a tick so the element is visible (a hidden
        // element cannot take focus) before we ask for it.
        // Focus the dialog AND trap Tab inside it. The bare focus() this
        // replaces satisfied the announcement half only: one Tab from the
        // dialog walked straight out to #sunSummaryChip in the page header,
        // Escape did nothing, and closing dropped focus to <body> instead of
        // returning it (deploy panel, accessibility lens, 2026-09-09). The
        // shared trap already does all three; this dialog simply never used
        // it. initialFocus keeps focus on the container so the question is
        // read before the first cell, which is why the bare focus() was here.
        if (ov) {
          _releaseHandoffTrap();
          _handoffTrapRelease = installModalFocusTrap(ov, {
            onEscape: _editHandoffSun,
            initialFocus: ov,
          });
        }

        // Picking a look IS the continue. One screen, one decision, and the
        // decision is made by looking rather than by reading a label.
        function pick(tier) {
          state.editorFilter = tier;
          state.vibeMasterTier = tier;
          // This IS an explicit user pick, just made on the bridge instead of
          // on the editor's own toggle. Without recording it that way the
          // editor threw it away twice: the image-install path hardcodes
          // editorFilter back to "raw", and _runForcedQualityCycle clears
          // _userFilterPick and then stages raw → rhef on its own. Net effect
          // was that "Original" still ended up Filtered, and "Enhanced" only
          // looked right by accident. handoffLook is the durable record; the
          // pin is what stops the forced cycle from taking over.
          state.handoffLook = tier;
          state._userFilterPick = tier;
          try { localStorage.setItem("mh_look", tier); } catch (_e) {}
          // The pin above stops the forced cycle from overriding this pick
          // LATER, but _activateVibe fires synchronously right after this
          // overlay opens (before the visitor can click anything) and its
          // forced cycle can already have painted the product grid with the
          // other tier by the time they decide. Force a repaint here so the
          // grid matches what was just picked, not whatever rendered last.
          if (typeof renderCanvas === "function") renderCanvas();
          if (typeof updateMockupDisplay === "function") updateMockupDisplay();
          // Animate the exit instead of an instant hide (contract: CSS
          // adds #confirmOverlay.is-leaving { animation: handoff-fade-out
          // 320ms ease forwards }). animationend does the real cleanup;
          // the 400ms timeout is a fallback if that event never fires
          // (animation interrupted, reduced-motion override, etc.); the
          // _leftOnce guard keeps the body class removal to exactly once.
          if (ov) {
            var _leftOnce = false;
            var _finishLeave = function () {
              if (_leftOnce) return;
              _leftOnce = true;
              _releaseHandoffTrap();
              ov.hidden = true;
              ov.classList.remove("is-leaving");
              document.body.classList.remove("handoff-confirm");
            };
            ov.classList.add("is-leaving");
            ov.addEventListener("animationend", _finishLeave, { once: true });
            setTimeout(_finishLeave, 400);
          } else {
            document.body.classList.remove("handoff-confirm");
          }
          if (typeof opts.afterPick === "function") {
            opts.afterPick();
          } else {
            if (typeof setStep === "function") setStep("product");
            setTimeout(function () { _landOnCategory(); }, 120);
          }
        }
        // Select, then Submit (Gilly, 2026-08-24) — a click on a quad cell no
        // longer commits by itself. Four pictures in a tight grid is easy to
        // mis-tap on a moving thumb, and the old single-click cards read that
        // mis-tap as the actual decision. Selecting only highlights a cell and
        // arms the submit button; Submit is the one action that actually
        // proceeds — pick(tier) for the two orderable Flat cells,
        // _openDimensionalExperience(look) for the two Dimensional ones (see
        // above for why those cannot commit an order yet).
        var _quadCells = [
          document.getElementById("chooseRaw"),
          document.getElementById("chooseRhef"),
          document.getElementById("chooseDimensionalRaw"),
          document.getElementById("chooseDimensionalRhef"),
        ].filter(Boolean);
        var _quadSelection = null; // { tier, form }
        var submitBtn = document.getElementById("handoffSubmitBtn");
        var submitHint = document.getElementById("handoffSubmitHint");
        var pickHint = document.getElementById("handoffPickHint");

        function _selectQuadCell(btn) {
          _quadSelection = { tier: btn.getAttribute("data-tier"), form: btn.getAttribute("data-form") };
          _quadCells.forEach(function (c) {
            var on = c === btn;
            c.setAttribute("aria-pressed", on ? "true" : "false");
            c.classList.toggle("is-selected", on);
          });
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Continue";
          }
          // No special hint on selection any more: all four cells order the
          // same way. The hint is reused as live status while a dimensional
          // master renders (see _orderDimensional).
          if (submitHint) submitHint.hidden = true;
          if (pickHint) pickHint.hidden = true;
        }
        _quadCells.forEach(function (c) {
          c.onclick = function () { _selectQuadCell(c); };
        });
        // Fresh overlay, fresh decision: a re-pick from a prior Sun must not
        // leave the previous identity's cell looking chosen for this one.
        _quadSelection = null;
        _quadCells.forEach(function (c) { c.setAttribute("aria-pressed", "false"); c.classList.remove("is-selected"); });
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = "Continue"; }
        if (submitHint) submitHint.hidden = true;
        if (pickHint) pickHint.hidden = false;

        // Carry the film's answers in, rather than asking them again.
        //
        // The experience already made the visitor choose Original vs Enhanced
        // (the HUD's LOOK toggle) and Flat vs Dimensional, and hands both over
        // as ?look= and ?form=. Landing on four unselected cards threw that
        // away and re-asked, which reads as the two halves of the product not
        // talking to each other — the single most avoidable friction on the
        // conversion path (audit in Chrome, 2026-08-26).
        //
        // Preselected, NOT auto-submitted: this is still the last look before
        // committing, and it is where the two treatments sit side by side at
        // full size, which is the comparison that sells the enhancement.
        try {
          var _hq = new URLSearchParams(location.search);
          var _look = _hq.get("look") === "raw" ? "raw" : _hq.get("look") === "rhef" ? "rhef" : null;
          var _form = _hq.get("form") === "dimensional" ? "dimensional" : _hq.get("form") === "flat" ? "flat" : null;
          if (_look) {
            var _want = _quadCells.filter(function (c) {
              return c.getAttribute("data-tier") === _look &&
                     c.getAttribute("data-form") === (_form || "flat");
            })[0];
            if (_want) _selectQuadCell(_want);
          }
        } catch (_e) { /* a malformed query must never block the handoff */ }

        // Ordering a Dimensional print.
        //
        // Until now both Dimensional cells were preview-only: Submit opened
        // the film instead of buying anything, because there was no
        // server-side path that could turn the 3D scene into a print master.
        // There is now — POST /api/generate with format:"dimensional" renders
        // it on the separate myheliograph-render app and returns an /asset
        // URL like any other master — so this joins the ordinary order flow
        // rather than being a side door (Gilly, 2026-08-26).
        //
        // The sky the visitor configured rides along, because the master has
        // to be the SAME PICTURE they approved in the cell above. Sending
        // date/wavelength alone would print a different sky from the preview,
        // which is the one thing a preview may never do.
        // Capture the print master from the plate the visitor is ALREADY
        // looking at.
        //
        // The remote renderer works, but it is structurally slow for reasons
        // that have nothing to do with the picture: it cold-starts a machine,
        // launches headless Chromium, reloads the whole 3D bundle, refetches
        // the NASA frames, waits up to 120s for texStatus and 180s for
        // rhefStatus, and then rasterises 2048-squared on SwiftShader — GL in
        // software, no GPU. Minutes.
        //
        // Meanwhile the exact image is finished, on screen, in the cell below
        // the Continue button, drawn by the visitor's own GPU (Gilly,
        // 2026-08-26: "I see the exact screenshot that I want — it's the
        // bottom row!"). The iframe is same-origin and PlateScene already
        // renders with preserveDrawingBuffer, so those pixels can simply be
        // read. The only thing missing is RESOLUTION: the cell is ~300px and a
        // print needs 2048.
        //
        // So the iframe is briefly moved off-screen at 2048-squared. R3F's own
        // ResizeObserver picks the new box up, which resizes the postprocessing
        // composer with it (setting gl size directly would leave bloom
        // rendering at the old size), one frame is drawn, and the canvas is
        // read. Then it is put back exactly as it was.
        function _captureDimensional(frame, size) {
          return new Promise(function (resolve, reject) {
            var win, canvas;
            try {
              win = frame.contentWindow;
              canvas = frame.contentDocument && frame.contentDocument.querySelector("canvas");
            } catch (_e) {
              reject(new Error("plate is cross-origin"));
              return;
            }
            if (!win || !canvas) { reject(new Error("plate has not rendered yet")); return; }
            // Only capture a plate that has actually resolved. A master
            // rasterised while the frame is still arriving is a mislabelled
            // print, which is worse than a slow one — the same reason
            // render-plate.mjs refuses rather than writing.
            var st = null;
            try { st = win.__store && win.__store.getState(); } catch (_e) {}
            if (!st || st.texStatus !== "ready") { reject(new Error("plate is not ready")); return; }

            var prevStyle = frame.getAttribute("style") || "";
            frame.style.cssText = prevStyle +
              ";position:fixed;left:-10000px;top:0;z-index:-1;" +
              "width:" + size + "px;height:" + size + "px;max-width:none;max-height:none;";
            var restore = function () { frame.setAttribute("style", prevStyle); };

            var tries = 0;
            (function waitForResize() {
              tries++;
              if (canvas.width >= size * 0.9) {
                // Two of the IFRAME's own frames, not the parent's: the parent
                // rAF says nothing about whether the plate has drawn.
                win.requestAnimationFrame(function () {
                  win.requestAnimationFrame(function () {
                    var url;
                    try { url = canvas.toDataURL("image/png"); }
                    catch (err) { restore(); reject(err); return; }
                    restore();
                    if (!url || url.length < 5000) { reject(new Error("capture came back empty")); return; }
                    resolve(url);
                  });
                });
                return;
              }
              if (tries > 80) { restore(); reject(new Error("plate would not resize")); return; }
              setTimeout(waitForResize, 50);
            })();
          });
        }

        // Install a dimensional master as EVERY tier's image.
        //
        // The first version put it in state.hqFilterImage alone, which looked
        // right and drew nothing: _renderCanvasInner resolves the image by
        // tier, and only the "hq_rhef" tier reads hqFilterImage. pick() sets
        // editorFilter to "rhef", so the canvas kept drawing the FLAT enhanced
        // preview and the printed tote came back with no sky on it (Gilly,
        // 2026-08-26). Measured: the capture itself was fine — 10.4% of the
        // frame outside the disk was lit in both the preview and the 2048
        // capture — while the editor canvas sat at 37.6%, which is the flat
        // frame's corona filling the whole square.
        //
        // Rather than invent a fourth tier — and fight the forced quality
        // cycle, the timeline UI and the checkout for it — every slot gets the
        // same image, because a dimensional order genuinely HAS one picture.
        // The tier switcher is hidden with it: three buttons that all produce
        // the same frame is exactly the "they look the same even at max zoom"
        // complaint an earlier fix went to some trouble to remove.
        function _installDimensional(img, dataUrl, look) {
          // originalImage IS the capture, and that matters for geometry.
          //
          // The editor's HQ path assumes the high-res image is the SAME
          // PICTURE as the reference, just larger — it derives the logical
          // frame from state.originalImage and scales. A dimensional capture
          // breaks that assumption: it is a small disk in a wide starfield,
          // not an upscale of the flat full-frame Sun. Leaving originalImage
          // pointing at the flat frame made the reference 1024 while the drawn
          // image was 2048, and the draw came out double-scaled — the Wall
          // Clock preview showed the top-left quadrant with the Sun shoved
          // into the corner (Gilly, 2026-08-26). Making the capture its own
          // reference keeps the frame self-consistent.
          // panX/panY are stored in REFERENCE pixels. Swapping the reference
          // from the flat frame (about 1024) to the 2048 capture left them
          // pointing at the old centre, which is the top-left quadrant of the
          // new image: the Matte Poster preview showed the Sun clipped into
          // the lower-right corner (2026-12-04). Rescale them to the new
          // reference so the framing carries over.
          var _oldRef = state.originalImage;
          if (_oldRef && _oldRef.naturalWidth && _oldRef.naturalHeight) {
            if (state.panX != null) state.panX = state.panX * img.naturalWidth / _oldRef.naturalWidth;
            if (state.panY != null) state.panY = state.panY * img.naturalHeight / _oldRef.naturalHeight;
          } else {
            state.panX = null;
            state.panY = null;
          }
          state.originalImage = img;
          state.jpgImage = img;
          state.rawBackendImage = img;
          state.rhefImage = img;
          state.hqFilterImage = img;
          state.hqFormat = "rhef";
          state.hqImageUrl = dataUrl;
          state.hqReady = true;
          state.dimensionalImageUrl = dataUrl;
          state.isDimensional = true;
          var toggle = document.getElementById("editorFilterToggle");
          if (toggle) toggle.hidden = true;
          if (typeof renderCanvas === "function") renderCanvas();
          if (typeof updateMockupDisplay === "function") updateMockupDisplay();
        }

        function _orderDimensional(look) {
          var sky = {};
          _SKY_CHIPS.forEach(function (pair) {
            var el = document.getElementById(pair[0]);
            sky[pair[1]] = !!(el && el.checked);
          });
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Building your Sun…";
          }
          // No duration promise here: the fast path is sub-second, and saying
          // "a minute or two" in front of it would be the copy inventing a
          // wait that does not happen. The remote fallback sets its own text
          // if it is ever reached.
          if (submitHint) submitHint.hidden = true;
          state.dimensionalOrder = { look: look, sky: sky };

          // Fast path: read it off the plate already on screen. Typically well
          // under a second, because there is nothing to render — it is drawn.
          var frameId = look === "rhef" ? "confirmPlateFrameRhef" : "confirmPlateFrameRaw";
          var liveFrame = document.getElementById(frameId);
          if (liveFrame) {
            _captureDimensional(liveFrame, 2048)
              .then(function (dataUrl) {
                return loadImage(dataUrl).then(function (img) {
                  _installDimensional(img, dataUrl, look);
                  pick(look);
                });
              })
              .catch(function (err) {
                // Anything at all — plate not armed, not resolved, a tainted
                // canvas — falls through to the render service below. It is
                // slow, but it is correct, and a slow order beats none.
                console.warn("[dimensional] live capture unavailable, rendering server-side:", err && err.message);
                _orderDimensionalRemote(look, sky);
              });
            return;
          }
          _orderDimensionalRemote(look, sky);
        }

        // The server-side renderer: the fallback, and the path a future
        // fulfilment job can reuse without a browser in the loop.
        function _orderDimensionalRemote(look, sky) {
          if (submitHint) {
            submitHint.hidden = false;
            submitHint.textContent =
              "Rendering your Sun as a body in space. This takes a minute or two.";
          }
          fetchWithTimeout(API_BASE + "/api/generate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              date: dateStr,
              time: timeStr || "12:00",
              wavelength: parseInt(wlNum, 10),
              format: "dimensional",
              look: look,
              sky: sky,
            }),
          }, 30000)
            .then(function (r) { return r.json(); })
            .then(function (d) {
              if (!d || !d.task_id) throw new Error(d && d.detail ? d.detail : "Could not start the render");
              return _pollDimensional(d.task_id);
            })
            .then(function (imageUrl) {
              var url = imageUrl.indexOf("/") === 0 ? API_BASE + imageUrl : imageUrl;
              return loadImage(url).then(function (img) {
                _installDimensional(img, url, look);
                pick(look);
              });
            })
            .catch(function (err) {
              if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = "Try again";
              }
              if (submitHint) {
                submitHint.hidden = false;
                submitHint.textContent =
                  (err && err.message ? err.message : "The render failed") +
                  " — you can try again, or pick a Flat print above.";
              }
            });
        }

        // Poll the same /api/status the flat HQ path uses.
        function _pollDimensional(taskId) {
          var started = Date.now();
          var DEADLINE_MS = 6 * 60 * 1000; // a 2048 SwiftShader render is minutes
          return new Promise(function (resolve, reject) {
            (function tick() {
              if (Date.now() - started > DEADLINE_MS) {
                reject(new Error("The render is taking longer than expected"));
                return;
              }
              fetchWithTimeout(API_BASE + "/api/status/" + taskId, {}, 15000)
                .then(function (r) { return r.json(); })
                .then(function (d) {
                  if (d && d.status === "completed" && d.image_url) { resolve(d.image_url); return; }
                  if (d && d.status === "failed") { reject(new Error(d.message || "The render failed")); return; }
                  setTimeout(tick, 3000);
                })
                .catch(function () { setTimeout(tick, 3000); });
            })();
          });
        }

        if (submitBtn) {
          submitBtn.onclick = function () {
            if (!_quadSelection) return;
            if (_quadSelection.form === "dimensional") {
              _orderDimensional(_quadSelection.tier);
            } else {
              pick(_quadSelection.tier);
            }
          };
        }

        // Same pick(tier), reachable without closing "Help me compare" first
        // (Gilly, 2026-08-18: closing it just to reach the cards was an
        // extra step once you've already decided by looking). Shown/hidden
        // alongside the slider itself via the compare button/close button.
        // .onclick (not addEventListener) so re-running _showHandoffConfirm
        // on a re-pick overwrites this instead of stacking a duplicate each
        // time — separate slot from _wireCompareSliderEl's own
        // addEventListener on these same two elements, so neither clobbers
        // the other.
        var comparePickGroup = document.getElementById("confirmComparePick");
        var cmpBtn = document.getElementById("confirmCompareBtn");
        var cmpClose = document.getElementById("confirmCompareCloseBtn");
        var cmpPickRaw = document.getElementById("confirmComparePickRaw");
        var cmpPickRhef = document.getElementById("confirmComparePickRhef");
        if (cmpBtn && comparePickGroup) cmpBtn.onclick = function () { comparePickGroup.classList.remove("hidden"); };
        if (cmpClose && comparePickGroup) cmpClose.onclick = function () { comparePickGroup.classList.add("hidden"); };
        if (comparePickGroup) comparePickGroup.classList.add("hidden");
        if (cmpPickRaw) cmpPickRaw.onclick = function () { pick("raw"); };
        if (cmpPickRhef) cmpPickRhef.onclick = function () { pick("rhef"); };
        // Legacy path: anything still clicking the old Continue gets the
        // enhanced look, which is what it silently did before.
        var cont = document.getElementById("confirmContinue");
        if (cont) cont.onclick = function () { pick("rhef"); };
        var ed = document.getElementById("confirmEdit");
        if (ed) ed.onclick = _editHandoffSun;
      } catch (_e) {
        // This used to be a bare `catch (_e) {}`. A silent swallow here has
        // now cost two separate live debugging sessions: the orphaned `nm`
        // ReferenceError (2026-08-17), and the persona-panel dead-end
        // (2026-08-18), both of which aborted this function before it ever
        // reached `ov.hidden = false` and left the visitor on a page where
        // clicking the primary CTA did visibly nothing.
        //
        // Two changes: say so in the console, and — more importantly — do
        // not strand the visitor. The look choice is a nicety; reaching the
        // product grid is the funnel. If the bridge cannot open, fall
        // through to the step it would have advanced to anyway.
        try { console.error("[handoff-confirm] could not open the look bridge:", _e); } catch (_e2) {}
        try {
          document.body.classList.remove("handoff-confirm");
          _releaseHandoffTrap();
          var _ovFail = document.getElementById("confirmOverlay");
          if (_ovFail) _ovFail.hidden = true;
          if (typeof setStep === "function") setStep("product");
        } catch (_e3) {}
      }
    }

    // A cat= in the URL is a strong, explicit signal: the visitor clicked a mug
    // in the 3D gallery, so drinkware is where they want to be. Treat it as
    // reliable rather than best-effort.
    //
    // Two things previously made it miss. state.scrollToCategoryOnLoad is
    // CONSUMED (set to null) by the install-image latch, so whichever path ran
    // second found nothing; and the scroll fired on a fixed timer that could
    // easily beat renderProducts, landing on a group that existed but was still
    // empty and therefore only a few pixels tall.
    //
    // So: read the durable _shareParams.cat, and wait until the group actually
    // has cards in it before scrolling.
    function _landOnCategory(maxTries) {
      var key = (_shareParams && _shareParams.cat) || state.scrollToCategoryOnLoad;
      if (!key) return false;
      var tries = 0;
      var limit = maxTries || 20;
      (function attempt() {
        tries++;
        var el = document.getElementById("cat-" + key);
        if (el && el.querySelector(".product-card")) {
          _scrollToEl(el, "start", true);
          state.scrollToCategoryOnLoad = null;
          return;
        }
        if (tries < limit) {
          setTimeout(attempt, 180);
        } else if (el) {
          // Group exists but never filled (empty category): the section top is
          // still a better landing than wherever the page happened to be.
          _scrollToEl(el, "start", true);
        }
      })();
      return true;
    }

    function _hydrateFromUrlParams() {
      try {
        // a category from the 3D gallery: scroll the product grid to that group
        // once the image installs (honored in the install-image latch)
        if (_shareParams.cat) state.scrollToCategoryOnLoad = _shareParams.cat;
        if (_shareParams.vibe) {
          // Curated slug — the card already carries its own date/wl/time via
          // static HTML attributes, so this is exactly a vibe-card click.
          var vCard = document.querySelector(
            '.vibe-card[data-vibe-slug="' + _shareParams.vibe.replace(/[^a-z0-9_]/gi, "") + '"]'
          );
          if (vCard) { _activateVibe(vCard); return; }
          // Unknown/mistyped slug — fall through to the bare date path below
          // rather than stranding the visitor on a dead link.
        }
        if (!_shareParams.d || !/^\d{4}-\d{2}-\d{2}$/.test(_shareParams.d)) return;
        var bdayInput = document.getElementById("vibeBirthdayInput");
        var bdayCard = bdayInput && bdayInput.closest(".vibe-card");
        if (!bdayInput || !bdayCard) return;
        if ((bdayInput.min && _shareParams.d < bdayInput.min) ||
            (bdayInput.max && _shareParams.d > bdayInput.max)) {
          // Out of range (e.g. an old link from before the mission started,
          // or a clock-skewed "future" date). Land on a clean page rather
          // than surface the sender's date with an error banner attached.
          return;
        }
        var t = /^\d{2}:\d{2}$/.test(_shareParams.t) ? _shareParams.t : "";
        var wlNum = parseInt(_shareParams.wl, 10);
        var hasWl = !isNaN(wlNum) && !!(wlGrid && wlGrid.querySelector('.wl-card[data-wl="' + wlNum + '"]'));
        bdayInput.value = _shareParams.d;
        bdayInput.dispatchEvent(new Event("change", { bubbles: true }));
        bdayCard.setAttribute("data-vibe-date", _shareParams.d);
        bdayCard.setAttribute("data-vibe-time", t);
        // A wavelength in the link means "the sender already chose this" —
        // skip the HEK-suggestion auto-pick and go straight to it, same as
        // a curated vibe card. No wl → let HEK suggest + auto-advance, same
        // as a normal birthday-card submit.
        bdayCard.setAttribute("data-vibe-wl", hasWl ? String(wlNum) : "");
        if (!hasWl && typeof _armAutoSun === "function") _armAutoSun();
        // A wl in the link means this is a 3D-experience handoff: show the
        // branded "confirm your Sun" bridge on top while the pipeline warms.
        if (hasWl) _showHandoffConfirm(_shareParams.d, t, wlNum);
        _activateVibe(bdayCard, { fromBirthday: true });
      } catch (_e) {}
    }
    // Deferred to a fresh task: _activateVibe() (called synchronously from
    // here for curated/date params) kicks off image install work whose
    // callbacks assume the module has finished its top-level pass (e.g.
    // variantCache, declared further down this file, must exist). Calling
    // this inline can run that chain before the rest of the script — and
    // its later declarations — have executed.
    setTimeout(_hydrateFromUrlParams, 0);

    // ── Shareable deep links: write-back ──────────────────────────
    // Keeps the address bar in sync with the live selection so (a) hitting
    // refresh mid-edit reloads the SAME Sun instead of landing back on a
    // blank step "product" — the demote guard in phase 1 needs state.
    // selectedProduct set before it runs, which only works if the URL
    // already carries `p` — and (b) the Share button can just read
    // location.href instead of re-deriving params. Piggybacks
    // _persistEditorState()'s existing cadence (5 s while editing +
    // beforeunload) rather than adding a new timer. Only ever touches its
    // own keys — ?api=/?debug=/?operator=/?legacy-canvas= pass through
    // untouched.
    function _syncUrlParams() {
      try {
        // Pristine-visit guard (Gilly, 2026-08-15): until the visitor has
        // actually chosen something (a product, a vibe, their own image), a
        // bare myheliograph.com must STAY bare. Without this, the persist
        // interval stamped the untouched landing defaults (?d=&wl=) into the
        // URL within seconds of arrival. Sharing a pristine page still works:
        // a bare URL lands the recipient on those same defaults anyway.
        if (!state.selectedProduct && !state.activeVibeSlug && !state.userPickedImage) {
          return;
        }
        var params = new URLSearchParams(window.location.search);
        function setOrClear(key, val) {
          if (val) params.set(key, val); else params.delete(key);
        }
        setOrClear("p", state.selectedProduct || "");
        var slug = (state.activeVibeSlug && state.activeVibeSlug !== "birthday") ? state.activeVibeSlug : "";
        setOrClear("vibe", slug);
        if (slug) {
          // The vibe slug already implies date/wl/time — don't carry
          // redundant (and potentially stale, if the user nudged the
          // wavelength afterward) raw params alongside it.
          params.delete("d"); params.delete("t"); params.delete("wl");
        } else {
          setOrClear("d", (dateInput && dateInput.value) || "");
          setOrClear("t", (timeInput && _userTouchedTime && timeInput.value) || "");
          setOrClear("wl", state.wavelength || "");
        }
        var qs = params.toString();
        var newSearch = qs ? "?" + qs : "";
        if (newSearch !== window.location.search) {
          history.replaceState(history.state, "", location.pathname + newSearch + location.hash);
        }
      } catch (_e) {}
    }

    // ── Share button ───────────────────────────────────────────────
    function _shareCurrentSun() {
      _syncUrlParams();
      var url = location.href;
      var dateTxt = (dateInput && dateInput.value) || "";
      var title = "My Heliogram" + (dateTxt ? ": the Sun on " + dateTxt : "");
      if (navigator.share) {
        // Fire-and-forget: a user-cancelled share is not an error worth
        // surfacing, and most browsers reject the promise on cancel.
        var plainShare = function () {
          navigator.share({ title: title, url: url }).catch(function () {});
        };
        // MH-18: where files can be shared, send the day's card with the link.
        // Any failure (no date, card fetch, canShare says no) is plain share.
        var q = new URLSearchParams(location.search);
        if (navigator.canShare && q.get("d") && window.fetch && window.File) {
          var cardQs = "d=" + encodeURIComponent(q.get("d")) +
            (q.get("t") ? "&t=" + encodeURIComponent(q.get("t")) : "") +
            (q.get("wl") ? "&wl=" + encodeURIComponent(q.get("wl")) : "");
          fetch("/api/og_card?" + cardQs).then(function (r) {
            var ct = r.headers.get("Content-Type") || "";
            if (!r.ok || ct.indexOf("image/jpeg") !== 0) throw new Error("no card");
            return r.blob();
          }).then(function (blob) {
            var file = new File([blob], "sun-" + q.get("d") + ".jpg", { type: "image/jpeg" });
            var data = { title: title, url: url, files: [file] };
            if (!navigator.canShare(data)) throw new Error("files not shareable");
            return navigator.share(data).catch(function () {});
          }).catch(plainShare);
          return;
        }
        plainShare();
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          showToast("Link copied — this exact Sun, shareable.");
        }).catch(function () { _shareFallbackPrompt(url); });
        return;
      }
      _shareFallbackPrompt(url);
    }
    function _shareFallbackPrompt(url) {
      // showModal's message is developer-authored HTML (see its own
      // callers elsewhere), so a readonly input can ride along inside
      // it: smallest way to host an input without a bespoke overlay.
      showModal(
        "Copy this link",
        "Copy this link:<br>" +
          '<input type="text" class="share-link-input" readonly ' +
          'value="' + escapeHtml(url) + '" ' +
          'style="width:100%;box-sizing:border-box;padding:8px 10px;margin-top:8px;' +
          'font-size:0.9rem;" ' +
          'onfocus="this.select()" onclick="this.select()">',
        null,
        "Done"
      );
      setTimeout(function () {
        var inp = document.querySelector(".modal-overlay .share-link-input");
        if (inp) { inp.focus(); inp.select(); }
      }, 30);
    }
    (function _wireShareButtons() {
      ["btnShareSun", "btnShareSunImageStep"].forEach(function (id) {
        var btn = document.getElementById(id);
        if (btn) btn.addEventListener("click", _shareCurrentSun);
      });
    })();
    // Show the image-step Share button once there's actually a Sun loaded.
    // Reuses the same readiness hook the compare-mode button syncs from
    // (updateFilterTimelineUI already runs on every tier/status change).
    function _syncShareImageStepBtn() {
      var btn = document.getElementById("btnShareSunImageStep");
      if (btn) btn.classList.toggle("hidden", !state.originalImage);
    }

    // Expose for debugging / future callers (e.g. the birthday CTA).
    try { window.SolarArchive = window.SolarArchive || {}; window.SolarArchive.fetchHEKBestTime = fetchHEKEvents; window.SolarArchive.fetchHEKEvents = fetchHEKEvents; } catch (_e) {}

    function _resetTouchedLatchesForNewDate() {
      // A fresh date means previous time / wavelength choices were for a
      // DIFFERENT day's events; clearing the latches lets HEK + the
      // wavelength-suggest caption do their job again. Without this, a
      // vibe-card click would permanently suppress suggestions for the
      // rest of the session.
      _userTouchedTime = false;
      _userTouchedWavelength = false;
      _lastSuggestionKey = "";
      if (wlGrid) {
        wlGrid.querySelectorAll(".wl-card.is-suggested").forEach(function (el) {
          el.classList.remove("is-suggested");
        });
      }
    }

    if (dateInput) {
      // Validate date before firing the HEK + wavelength pipeline. Partial
      // typed input (e.g. "2020-01-") and out-of-range values (pre-2010 or
      // future) used to fire HEK queries that silently returned stale or
      // wrong data. Now we hold fire until the value is complete + in range.
      var _isValidDate = function (val) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(val || "")) return false;
        if (dateInput.min && val < dateInput.min) return false;
        if (dateInput.max && val > dateInput.max) return false;
        return true;
      };
      var _runDateChange = function () {
        var v = dateInput.value;
        if (!_isValidDate(v)) return;
        if (v !== "2014-10-24") state.isDefaultActive = false;
        _resetTouchedLatchesForNewDate();
        fetchHEKBestTime(v);
        loadWavelengthThumbnails();
      };
      dateInput.addEventListener("change", _runDateChange);
      var _dateInputTimer = null;
      dateInput.addEventListener("input", function() {
        clearTimeout(_dateInputTimer);
        _dateInputTimer = setTimeout(_runDateChange, 250);
      });
    }
    // Time changes: same flow as date, since JPG previews and FITS queries
    // are now anchored to the user-picked time of day. We re-load the
    // wavelength thumbnails (Helioviewer JPGs) and let any active wave
    // re-trigger a preview fetch through the existing date pipeline.
    if (timeInput) {
      timeInput.addEventListener("change", loadWavelengthThumbnails);
    }
    if (dateInput) {
      // Default to one week ago so users see wavelength tiles on first paint
      // AND land on a date where the HQ RHEF science images are reliably
      // available. The JPG previews publish within hours of observation, but
      // the full-resolution FITS pipeline (needed for "HQ RHEF" and print-
      // quality output) takes a few days to catch up — so defaulting to today
      // produces a good preview but can strand checkout waiting for HQ to
      // exist. A 7-day lag sidesteps that without confusing anyone.
      if (!dateInput.value) {
        // Default to a famously photogenic day — AR 2192, the largest
        // sunspot group in 24 years (2014-10-24) — so the landing page
        // and product mockups show a stunning sun out of the gate
        // instead of a quiet 1-week-ago disk. A FIXED date means every
        // visitor shares the same server-side HQ cache, so it's cheap
        // after the first render. Users change it to their own moment.
        dateInput.value = "2014-10-24";
        // Fire change so the tile-thumbnail pipeline runs immediately.
        dateInput.dispatchEvent(new Event("change", { bubbles: true }));
        // Preload the default wavelength (193) so the product tiles
        // render real mockups of the default sun on landing — no tile
        // click required. Mark the 193 tile selected to match. We do
        // NOT set scrollToProductsOnLoad, so the page doesn't yank the
        // user down; the mockups just populate in place below.
        state.wavelength = 193;
        // Clear any stale .selected from the static markup (171 is
        // pre-marked) so we don't end up with TWO selected tiles
        // (persona-sweep finding).
        if (wlGrid) {
          wlGrid.querySelectorAll(".wl-card.selected").forEach(function (c) {
            c.classList.remove("selected");
          });
        }
        var _defTile = wlGrid && wlGrid.querySelector('.wl-card[data-wl="193"]');
        if (_defTile) _defTile.classList.add("selected");
        // Probe for the pre-rendered HQ-RHEF of the default tuple on the
        // server's persistent disk (Phase A — see /api/admin/warm_default).
        // If present, prime hqCache + state so the very next HQ check
        // short-circuits to the cached PNG instead of running the 1–3 min
        // pipeline. Cache MISS is fine — the server's do_generate_sync
        // self-restores from /var/data on the eventual HQ request anyway.
        function _primeDefaultHQ() {
          // STRESS-015: the legacy /asset/hq_SDO_193_20141024.png path
          // no longer exists on prod (the file moved to the per-vibe
          // tree). Switch to the canonical AR 2192 RHEF full asset
          // that the vibe-warm pipeline produces. Same content, no
          // 404 spam in the network tab.
          var defaultUrl = "/asset/default/vibe/ar2192/rhef_full.png";
          var probe = new Image();
          probe.crossOrigin = "anonymous";
          probe.onload = function () {
            try {
              // Populate hqCache ONLY. This handler fires whenever a 13 MB
              // download happens to finish — by which time the user has very
              // likely already picked a different date/wavelength. It used to
              // also write state.hqReady/hqImageUrl/hqFilterImage/hqFormat and
              // call _hqApplyUpgrade("rhef"), with no selection guard, so it
              // slammed this AR 2192 193 Å image over whatever the user had
              // actually chosen (and poisoned state.hqImageUrl, which
              // _getCheckoutImageBase64 uploads as the print source — a
              // customer could be shown their Sun and shipped AR 2192).
              // The cache write alone is this function's entire purpose:
              // startHqFilterGeneration looks up this exact key and then sets
              // state through its own _selStale-guarded path, which is correct
              // for the one visitor who really is on the untouched default.
              if (typeof hqCache !== "undefined") {
                var cacheKey = "2014-10-24T12:00_193_hq_rhef";
                hqCache[cacheKey] = { url: defaultUrl, imageObj: probe };
              }
            } catch (_e) { /* prime failed; cold path still works */ }
          };
          probe.onerror = function () { /* not cached yet — fine */ };
          probe.src = defaultUrl;
        }
        // Defer the 13 MB default-HQ prime until the visitor has made a real
        // selection (confirmed a date + look and moved past step "image").
        // It warms hqCache for the rare visitor who enters the editor on the
        // untouched default image, but arming it on window 'load' (2026-07-24
        // landing-perf audit) still charged every bare landing the same
        // 13 MB fetch, selection or not (QA sweep, 2026-09-14: traced to
        // this exact URL — confirmed via console instrumentation that
        // _applyStep's OWN initial "image -> image" boot dispatch fires
        // before this listener even attaches, so only a later, real
        // transition ever reaches it). "image" is the only step reached
        // with no selection at all; every later step (product, editor,
        // review) means the visitor picked something.
        var _armPrime = function () {
          (window.requestIdleCallback || function (cb) { setTimeout(cb, 1500); })(
            _primeDefaultHQ, { timeout: 15000 }
          );
        };
        document.body.addEventListener("solar-archive:step-change", function _onFirstSelection(ev) {
          if (ev.detail && ev.detail.to && ev.detail.to !== "image") {
            document.body.removeEventListener("solar-archive:step-change", _onFirstSelection);
            _armPrime();
          }
        });
        // Product-first refactor: do NOT auto-load the default 193 Å
        // image on cold load. The user is on step "product" and the
        // Phase B Printify mockups render photoreal previews without a
        // source image. Loading 193 Å here would (a) fire the "193 Å
        // loaded!" toast and (b) advance the step machine to "image"
        // before the user picked a product. The image now loads only
        // when the user clicks a vibe card.
        // Shareable deep links: a URL with p/d/wl/vibe params also parks
        // currentStep off "product" this early (so the demote guard
        // doesn't strand it) — but _hydrateFromUrlParams (deferred to
        // after this script finishes) is what actually loads the right
        // image. Firing this legacy 193 Å default-load in the meantime
        // races it with stale/pre-hydration inputs (wrong date, no
        // product's variant data loaded yet) and crashes downstream.
        if (typeof loadHelioviewerPreview === "function" &&
            state.currentStep !== "product" &&
            !(_shareParams.p || _shareParams.d || _shareParams.vibe)) {
          loadHelioviewerPreview(193, dateInput.value);
        }
      }
    }

    // Fetch the pre-rendered REAL Printify mockup manifest (Phase B). When
    // present, renderProducts renders <img> tiles of the actual products
    // instead of JS canvas approximations. Missing / 404 is fine — the cards
    // fall through to the canvas branch.
    //
    // Module scope on purpose. This used to live inside
    // `if (dateInput) { if (!dateInput.value) { ... } }`, which meant it only
    // ran when the date field was empty at bootstrap. Browsers restore
    // <input type="date"> values across a soft reload, so on F5 the whole
    // block was skipped, the manifest was never fetched, and every card fell
    // to the canvas approximation.
    // Keys the store no longer sells. They stay in the volume's manifest file
    // (it only ever gains keys); the parsed copy loses them here (MH-9). Keep in
    // step with _RETIRED_MANIFEST_KEYS in api/main.py (test_catalog_drift.py).
    var _RETIRED_MANIFEST_KEYS = ["phone_case"];
    (function _fetchDefaultMockupManifest() {
      fetch("/asset/default/default_mockups.json", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (json) {
          if (!json || typeof json !== "object") return;
          // setter — `defaultMockupManifest` is a `let` binding in state.js
          // and module imports are read-only from outside the declaring module.
          for (var _rk = 0; _rk < _RETIRED_MANIFEST_KEYS.length; _rk++) delete json[_RETIRED_MANIFEST_KEYS[_rk]];
          setDefaultMockupManifest(json);
          // Unconditional repaint: a manifest that resolves after the user has
          // already picked a Sun still needs to reveal itself.
          if (typeof renderProducts === "function") renderProducts();
          // Race-safety: a user who selected a product BEFORE the manifest
          // returned would still see the buy/download button disabled.
          if (state.selectedProduct) {
            if (typeof updateBuyButtonState === "function") updateBuyButtonState();
            if (typeof _applyBetaModeUI === "function") _applyBetaModeUI();
          }
        })
        .catch(function () { /* not warmed yet — fine */ });
    })();

    // Eager-render the product grid pre-image so users can browse the catalog
    // while a wavelength image is loading (or before they even pick one). The
    // cards render with their fa-icon placeholders; renderProducts() already
    // handles the no-image case by disabling the Select buttons and showing
    // "Select wavelength first". Once an image loads, renderProducts() is
    // called again and upgrades each card to its canvas/Printify mockup.
    if (productSection) {
      productSection.classList.remove("hidden");
      if (typeof renderProducts === "function") renderProducts();
    }

    // ── Landing showcase: diptych by default, slider on demand ──
    // The static diptych is the default because it tested as the single
    // best-understood element on the page and needs no interaction to land.
    // Clicking it upgrades IN PLACE to this wipe slider for anyone who wants
    // to explore. Self-contained: pointer + keyboard drive the --split custom
    // property; if either co-registered webp fails to load we swap the whole
    // showcase for the baked quality_strip.webp so it can never render broken.
    // Generalized so the same draggable-divider widget can be reused
    // wherever a raw/enhanced comparison is useful — originally just the
    // marketing quality strip's canned demo pair, now also the handoff
    // bridge's "Help me compare" (2026-08-17, Gilly: "I just really like
    // that particular widget"), wired to the visitor's OWN fetched images
    // instead of the fixed demo webps. opts.activator is whatever opens the
    // slider (the diptych button for the marketing strip; a plain button
    // for the bridge, which has no diptych to swap out). Returns a small
    // handle so callers with dynamic images (the bridge) can push new
    // src's in and reset to the closed state each time it reopens.
    function _wireCompareSliderEl(el, opts) {
      opts = opts || {};
      var diptych = opts.diptych || null;
      var activator = opts.activator || diptych;
      var closeBtn = opts.closeBtn || null;
      var fallbackSrc = opts.fallbackSrc || "/asset/default/quality_strip.webp";
      // MH-11: the spoken value names the two halves ("original" and
      // "filtered" by default); the editor instance changes them per mode.
      var leftWord = "original", rightWord = "filtered";
      if (!el) return null;
      var over = el.querySelector(".compare-over");
      var under = el.querySelector(".compare-under");
      var handle = el.querySelector(".compare-handle");
      if (!over || !under || !handle) return null;

      var teased = false;
      var teaseRaf = null;
      function _cancelTease() {
        teased = true;
        if (teaseRaf) { cancelAnimationFrame(teaseRaf); teaseRaf = null; }
      }

      var _fellBack = false;
      function _fallbackStatic() {
        if (_fellBack) return;   // both images can error; only swap once
        _fellBack = true;
        var img = document.createElement("img");
        img.src = fallbackSrc;
        img.alt = under.alt || "The Sun before and after processing.";
        img.className = "quality-strip-fallback";
        img.loading = "lazy";
        // Replace the whole showcase, not just the slider — the diptych uses
        // the same two webps, so if one is missing it is broken too.
        if (diptych) diptych.remove();
        el.replaceWith(img);
      }
      // The fallback is DESTRUCTIVE by design: it removes `diptych` and
      // replaces the slider with one static image. That is right for the
      // marketing strip, whose diptych and slider are two views of the same
      // canned demo pair, and catastrophic for the handoff bridge, where
      // `diptych` is #handoffChoicesGroup — the Original/Enhanced cards that
      // ARE the decision. A single failed thumb there deleted the only way
      // to choose a look and left an overlay with no controls in it.
      // Caught locally while walking the funnel after the commit-latch fix
      // (2026-08-18); the bridge's images are per-visitor and fetched live,
      // so they fail far more readily than the two bundled marketing webps.
      if (opts.allowFallback !== false) {
        over.addEventListener("error", _fallbackStatic);
        under.addEventListener("error", _fallbackStatic);
      } else {
        // Bridge behaviour: a broken comparison image just retires the
        // optional comparison, leaving the two choice cards untouched.
        var _hideCompare = function () {
          try {
            el.classList.add("hidden");
            if (activator) activator.classList.add("hidden");
            if (diptych) diptych.classList.remove("hidden");
          } catch (_e) {}
        };
        over.addEventListener("error", _hideCompare);
        under.addEventListener("error", _hideCompare);
      }
      if (diptych && opts.allowFallback !== false) {
        diptych.querySelectorAll(".diptych-img").forEach(function (im) {
          im.addEventListener("error", _fallbackStatic);
        });
      }

      function _split() {
        var v = parseFloat(el.style.getPropertyValue("--split"));
        return isNaN(v) ? 50 : v;
      }
      function _set(pct) {
        pct = Math.max(0, Math.min(100, pct));
        el.style.setProperty("--split", pct + "%");
        var r = Math.round(pct);
        handle.setAttribute("aria-valuenow", String(r));
        handle.setAttribute("aria-valuetext", r + "% " + leftWord + ", " + (100 - r) + "% " + rightWord);
      }

      var dragging = false;
      function _fromEvent(e) {
        var r = el.getBoundingClientRect();
        return ((e.clientX - r.left) / r.width) * 100;
      }
      el.addEventListener("pointerdown", function (e) {
        dragging = true;
        _cancelTease();
        try { el.setPointerCapture(e.pointerId); } catch (_e) {}
        _set(_fromEvent(e));
        e.preventDefault();
      });
      el.addEventListener("pointermove", function (e) {
        if (dragging) _set(_fromEvent(e));
      });
      function _endDrag(e) {
        dragging = false;
        try { el.releasePointerCapture(e.pointerId); } catch (_e) {}
      }
      el.addEventListener("pointerup", _endDrag);
      // pointercancel fires when touch-action: pan-y hands a vertical drag
      // back to the browser for scrolling — exactly the mobile case.
      el.addEventListener("pointercancel", _endDrag);

      handle.addEventListener("keydown", function (e) {
        if (e.key === "ArrowLeft")       { _cancelTease(); _set(_split() - 5); }
        else if (e.key === "ArrowRight") { _cancelTease(); _set(_split() + 5); }
        else if (e.key === "Home")       { _cancelTease(); _set(0); }
        else if (e.key === "End")        { _cancelTease(); _set(100); }
        else return;
        e.preventDefault();
      });

      // Activation: swap the diptych out for this slider, in place. The tease
      // (50 → 35 → 50 over 1.2 s) now runs HERE rather than on scroll-into-
      // view — the user has just opted in, so it reads as "here is the handle"
      // instead of an unexplained twitch on a static image. Skipped under
      // prefers-reduced-motion, which leaves a fully-draggable static 50/50.
      function _activateSlider() {
        if (diptych) diptych.classList.add("hidden");
        el.classList.remove("hidden");
        try { handle.focus({ preventScroll: true }); } catch (_e) {}
        var reduced = (typeof _prefersReducedMotion === "function") && _prefersReducedMotion();
        // opts.tease === false: no motion at all (the editor instance).
        if (reduced || teased || opts.tease === false) return;
        teased = true;
        var t0 = null, DUR = 1200;
        function frame(ts) {
          if (t0 === null) t0 = ts;
          var p = Math.min(1, (ts - t0) / DUR);
          _set(50 - 15 * Math.sin(p * Math.PI));
          if (p < 1) teaseRaf = requestAnimationFrame(frame);
          else teaseRaf = null;
        }
        teaseRaf = requestAnimationFrame(frame);
      }
      // Back out to the static side-by-side. Restores the default view and
      // returns focus to whatever opened the slider, so a keyboard user
      // isn't dumped at the top of the document.
      function _deactivateSlider() {
        // Only a close FROM the slider returns focus to what opened it. The
        // handoff bridge calls deactivate() as a reset every time it opens
        // (see _showHandoffConfirm), and that reset was pulling focus onto
        // "Help me compare" a frame after the dialog had deliberately taken
        // it — so the dialog's own question was never the announced thing
        // (deploy panel, 2026-09-09).
        var cameFromSlider = el.contains(document.activeElement);
        if (teaseRaf) { cancelAnimationFrame(teaseRaf); teaseRaf = null; }
        _set(50);                       // hand it back at a clean 50/50
        el.classList.add("hidden");
        if (diptych) diptych.classList.remove("hidden");
        if (cameFromSlider) {
          try { if (activator) activator.focus({ preventScroll: true }); } catch (_e) {}
        }
      }
      if (closeBtn) {
        closeBtn.addEventListener("click", function (e) {
          // The slider's own pointerdown handler sets the split from click x;
          // stop it so hitting ✕ doesn't yank the divider first.
          e.stopPropagation();
          _deactivateSlider();
        });
        // Don't let the ✕ start a divider drag either.
        closeBtn.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
      }
      // Escape is the expected way out of a mode once it has focus.
      el.addEventListener("keydown", function (e) {
        if (e.key === "Escape" || e.key === "Esc") {
          e.preventDefault();
          _deactivateSlider();
        }
      });
      // opts.autoActivate === false: the caller prepares the images first
      // and calls activate() itself (the editor instance, MH-11).
      if (activator && opts.autoActivate !== false) activator.addEventListener("click", _activateSlider);
      return {
        activate: _activateSlider,
        deactivate: _deactivateSlider,
        setImages: function (overSrc, underSrc) {
          _fellBack = false;
          over.src = overSrc;
          under.src = underSrc;
        },
        // MH-11: which control gets focus back on close, and the words the
        // slider speaks for its two halves.
        setActivator: function (btn) { activator = btn || activator; },
        setWords: function (left, right) {
          leftWord = left || leftWord;
          rightWord = right || rightWord;
          _set(_split());
        },
        isOpen: function () { return !el.classList.contains("hidden"); },
      };
    }
    // Set below, wired at load; used later by _showHandoffConfirm each time
    // the bridge opens.
    var _confirmCompareSlider = null;
    (function () {
      _wireCompareSliderEl(document.getElementById("compareSlider"), {
        diptych: document.getElementById("qualityDiptych"),
        closeBtn: document.getElementById("compareCloseBtn"),
      });
      // Handoff bridge's "Help me compare" — same widget, this visitor's
      // own images. Its src's are pushed in by _showHandoffConfirm each
      // time the bridge opens (see _confirmCompareSlider.setImages there).
      _confirmCompareSlider = _wireCompareSliderEl(document.getElementById("confirmCompareSlider"), {
        diptych: document.getElementById("handoffChoicesGroup"),
        activator: document.getElementById("confirmCompareBtn"),
        closeBtn: document.getElementById("confirmCompareCloseBtn"),
        // Never let a failed comparison image delete the choice cards.
        allowFallback: false,
      });
    })();

    // ── Editor drag comparison (MH-11) ──────────────────────────
    // The same widget over the editor canvas. Both halves are composed once,
    // when the buyer opens it (never per frame), by renderCanvas itself with
    // the print-file flag set, so they carry this design's crop, colour
    // edits, vignette and text, and no CSS filter touches either one.
    // "Compare Original / Enhanced" wipes between the two looks; "Your Sun
    // vs newest printable day" wipes between the buyer's day and the
    // /api/data_frontier day, both in the Original look, fetched once per
    // wavelength per page load. No tease animation here, so there is no
    // motion to switch off; arrow keys move the divider in 5 percent steps.
    (function initEditorCompare() {
      var el = document.getElementById("editorCompareSlider");
      var lookBtn = document.getElementById("editorCompareBtn");
      var newestBtn = document.getElementById("editorCompareNewestBtn");
      var note = document.getElementById("editorCompareNote");
      var slider = _wireCompareSliderEl(el, {
        activator: lookBtn,
        closeBtn: document.getElementById("editorCompareCloseBtn"),
        allowFallback: false,
        autoActivate: false,
        tease: false,
      });
      if (!slider || !lookBtn || !newestBtn) return;
      var newestByWl = {};
      function say(t) { if (note) note.textContent = t || ""; }

      // One render of the current design with the given tier, drawn the way
      // the print file is (no orange frame or guides), then the editor is
      // put back exactly as it was.
      function shot(filter, jpgStandIn) {
        var saved = { f: state.editorFilter, burn: state._burningCanvas, jpg: state.jpgImage };
        var url = null;
        state.editorFilter = filter;
        state._burningCanvas = true;
        if (jpgStandIn) state.jpgImage = jpgStandIn;
        try {
          renderCanvas();
          url = solarCanvas.toDataURL("image/png");
        } catch (_e) {
          url = null;   // a canvas tainted by a cross-origin image cannot be read back
        } finally {
          state.editorFilter = saved.f;
          state._burningCanvas = saved.burn;
          state.jpgImage = saved.jpg;
          renderCanvas();
        }
        return url;
      }

      function show(mode, leftUrl, rightUrl) {
        if (!leftUrl || !rightUrl) { say("This comparison is not available for this image."); return; }
        var labels = compareLabels(mode, dateInput && dateInput.value, _dataFrontier);
        slider.setImages(leftUrl, rightUrl);
        el.querySelector(".compare-label-left").textContent = labels.left;
        el.querySelector(".compare-label-right").textContent = labels.right;
        slider.setWords(labels.leftWord, labels.rightWord);
        slider.setActivator(mode === "newest" ? newestBtn : lookBtn);
        say("");
        slider.activate();
      }

      function open(mode) {
        if (!state.originalImage) { say("Your design is still loading."); return; }
        var f = lookFilters(_filterIsReady);
        if (mode === "look") {
          if (!f.enhanced) { say("Enhanced is still developing; try again when it is ready."); return; }
          show(mode, shot(f.original), shot(f.enhanced));
          return;
        }
        var url = newestDayThumbUrl(API_BASE, _dataFrontier, state.wavelength);
        if (!url) {
          say("The newest printable day is not known yet; try again in a moment.");
          _applyDataFrontier();
          return;
        }
        var wl = String(state.wavelength);
        if (!newestByWl[wl]) newestByWl[wl] = loadImage(url);
        say("Fetching the newest printable day\u2026");
        newestByWl[wl].then(function (img) {
          if (String(state.wavelength) !== wl) { say(""); return; }
          show(mode, shot(f.original), shot("jpg", img));
        }, function () {
          delete newestByWl[wl];
          say("Could not fetch the newest printable day; try again in a moment.");
        });
      }

      lookBtn.addEventListener("click", function () { open("look"); });
      newestBtn.addEventListener("click", function () { open("newest"); });
      // The halves are a snapshot of the design when the comparison opened,
      // so any other edit closes it rather than leave a stale picture over
      // the canvas.
      var toolbar = document.querySelector("#editSection .edit-toolbar");
      if (toolbar) {
        var closeOnEdit = function (e) {
          if (!slider.isOpen()) return;
          if (e.target && e.target.closest && e.target.closest("#editorCompareBtn, #editorCompareNewestBtn")) return;
          slider.deactivate();
        };
        toolbar.addEventListener("input", closeOnEdit);
        toolbar.addEventListener("click", closeOnEdit);
      }
    })();

    // ── Quality strip: collapse after first view ─────────────────
    // The before/after showcase is worth seeing once, but pinned above
    // every step it just eats vertical space. Collapse it to a thin
    // re-open bar on the first real step transition; the bar toggles it
    // back. Guard on from!==to so the initial bootstrap sync (which can
    // dispatch step-change with from===to) doesn't collapse it on load.
    // Examples are opt-in. The date picker is the point of this page; the
    // famous-moment cards are a fallback for people who cannot think of a date.
    (function _wireVibeExamplesToggle() {
      var btn = document.getElementById("vibeExamplesToggle");
      var box = document.getElementById("vibeExamples");
      if (!btn || !box) return;
      btn.addEventListener("click", function () {
        var open = box.hasAttribute("hidden");
        if (open) box.removeAttribute("hidden"); else box.setAttribute("hidden", "");
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        btn.classList.toggle("is-open", open);
        // The cards were display:none until now, so their thumbnails may never
        // have been measured or lazily rendered; re-measure once they exist.
        if (open) {
          try { refreshTriggers(); } catch (_e) {}
          try { if (typeof loadWavelengthThumbnails === "function") loadWavelengthThumbnails(); } catch (_e) {}
        }
      });
    })();

    (function _wireQualityStripCollapse() {
      var strip = document.getElementById("qualityStrip");
      var bar = document.getElementById("qualityStripBar");
      if (!strip || !bar) return;
      document.body.addEventListener("solar-archive:step-change", function (e) {
        var d = (e && e.detail) || {};
        if (d.from && d.from !== d.to) strip.classList.add("collapsed");
      });
      bar.addEventListener("click", function () {
        var collapsed = strip.classList.toggle("collapsed");
        bar.setAttribute("aria-expanded", collapsed ? "false" : "true");
      });
      // Manual "Hide comparison" — collapse on demand.
      var hide = document.getElementById("qualityStripHide");
      if (hide) hide.addEventListener("click", function () {
        strip.classList.add("collapsed");
        bar.setAttribute("aria-expanded", "false");
      });
    })();

    // ── Toast ────────────────────────────────────────────────────
    var toastTimer = null;
    function showToast(msg, type) {
      type = type || "info";
      toastEl.textContent = msg;
      toastEl.className = "toast " + type;
      // setTimeout, NOT requestAnimationFrame (root cause of the months-old
      // "toast parked over the Buy button" reports): on a hidden tab rAF is
      // suspended but the 4 s removal timer still fires, so the removal ran
      // FIRST and the suspended rAF added .show afterwards with no timer
      // armed — a permanently stuck toast. Plain timers fire in order on
      // hidden tabs, so add(20ms) always precedes remove(4000ms).
      clearTimeout(toastEl._showTimer);
      toastEl._showTimer = setTimeout(function() { toastEl.classList.add("show"); }, 20);
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function() { toastEl.classList.remove("show"); }, 4000);
      // Always dismissable. A tester reported a toast parked over the Buy
      // button "for minutes" with no way to clear it (usability sweep
      // 2026-07-28); whatever kept re-arming the timer, the user should never
      // be stuck looking at one. Bound once — showToast runs on every message.
      if (!toastEl._dismissBound) {
        toastEl._dismissBound = true;
        toastEl.addEventListener("click", function () {
          clearTimeout(toastTimer);
          toastEl.classList.remove("show");
        });
      }

      // Update ARIA live region for screen readers. Errors go to the
      // assertive companion (#alertRegion) so they interrupt AT;
      // everything else stays polite via #statusRegion. Sam P1 round-2
      // (WCAG 4.1.3) — polite alone risks missed messages on critical
      // failures (failed download, generation failure).
      if (type === "error") {
        announceAlert(msg);
      } else {
        var statusRegion = document.getElementById("statusRegion");
        if (statusRegion) statusRegion.textContent = msg;
      }
    }

    // Assertive a11y announcer (Sam P1 round-2, WCAG 4.1.3). Writes to
    // #alertRegion which is role="alert" + aria-live="assertive".
    // Clear-then-set so consecutive identical messages re-announce.
    function announceAlert(msg) {
      var el = document.getElementById("alertRegion");
      if (!el) return;
      el.textContent = "";
      setTimeout(function() { el.textContent = String(msg || ""); }, 50);
    }

    // ── Custom modals (no alert/confirm/prompt) ──────────────────
    function showModal(title, message, onConfirm, confirmText, loadingText) {
      confirmText = confirmText || "OK";
      // Beta testers reported the confirm button gave no feedback that compute
      // had started — modal vanished instantly and the long-running work
      // behind it (image compositing, Printify upload, Shopify publish) felt
      // stalled. Button now swaps to a spinner + loadingText label the moment
      // it's clicked; modal stays open until the onConfirm's returned Promise
      // settles (or, for legacy non-Promise callbacks, for a short hold so
      // the spinner is perceptible before handoff to downstream UI).
      loadingText = loadingText || "Working\u2026";
      var overlay = document.createElement("div");
      overlay.className = "modal-overlay";
      overlay.innerHTML =
        '<div class="modal-box">' +
          "<h3>" + title + "</h3>" +
          "<p>" + message + "</p>" +
          '<div class="modal-actions">' +
            '<button class="btn-cancel">Cancel</button>' +
            '<button class="btn-confirm">' + confirmText + "</button>" +
          "</div>" +
        "</div>";
      document.body.appendChild(overlay);
      var btnCancel = overlay.querySelector(".btn-cancel");
      var btnConfirm = overlay.querySelector(".btn-confirm");
      btnCancel.addEventListener("click", function() {
        overlay.remove();
      });
      btnConfirm.addEventListener("click", function() {
        // Lock both buttons so double-clicks can't fire onConfirm twice and
        // the user can't cancel out halfway through a side-effecting call.
        btnConfirm.disabled = true;
        btnCancel.disabled = true;
        btnConfirm.classList.add("is-loading");
        btnConfirm.innerHTML = '<span class="btn-spinner"></span> ' + loadingText;

        var closed = false;
        function closeOnce() { if (!closed) { closed = true; overlay.remove(); } }
        // Hard failsafe: this modal sits in front of checkout — a stuck
        // overlay here doesn't just look broken, it hides a checkout that
        // may have ALREADY SUCCEEDED behind it (found live: a completed,
        // ready-to-pay Shopify link rendered underneath while this overlay
        // — still showing its disabled "Preparing…" button — blocked all
        // pointer events to it, indefinitely). Whatever the reason a normal
        // close signal didn't arrive, never let the overlay outlive it by
        // more than a few seconds.
        setTimeout(closeOnce, 8000);

        var result;
        try {
          result = onConfirm ? onConfirm() : undefined;
        } catch (err) {
          closeOnce();
          throw err;
        }
        if (result && typeof result.then === "function") {
          result.then(closeOnce, closeOnce);
        } else {
          // Legacy sync callback: let the browser paint the spinner frame,
          // then hold briefly so the state change is visible before close.
          // Plain setTimeout, not requestAnimationFrame — rAF is suspended
          // indefinitely on a backgrounded/hidden tab (confirmed live: a
          // tab with document.visibilityState "hidden" never ran a queued
          // rAF callback), so gating a modal-close on it can leave the
          // modal open forever even though the work behind it finished.
          // setTimeout still fires (throttled, not frozen) in that case.
          setTimeout(closeOnce, 350);
        }
      });
    }

    // Small HTML-escape helper. Used wherever we still need to
    // interpolate user/server-derived strings into an innerHTML
    // template (mockup status line, etc). Round-2 security audit
    // (Mira Sokolov, P0 HIGH) flagged unescaped interpolation as a
    // DOM XSS sink — keep this function in the same closure scope as
    // showInfo so refactor callers find it next to the other UI
    // helpers.
    function escapeHtml(s) {
      return String(s == null ? "" : s).replace(/[&<>"']/g, function(c) {
        return ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[c];
      });
    }

    // showInfo(title, message, opts)
    //   - title is always treated as text (safe-by-default).
    //   - message defaults to text. Pass opts={html:true} to opt in
    //     to HTML rendering — only safe for developer-authored strings
    //     (e.g. the Data credits modal). Any caller passing
    //     server/network-derived content MUST leave opts unset.
    // Round-2 security audit (Mira Sokolov, P0 HIGH): previously this
    // function string-concatenated title+message into innerHTML, so
    // any server-derived message (e.g. an HQ RHEF error from the
    // backend, a network error message) was an XSS sink. Inverting
    // the default to text-with-opt-in-HTML kills that class of bug.
    function showInfo(title, message, opts) {
      opts = opts || {};
      var overlay = document.createElement("div");
      overlay.className = "modal-overlay";
      var box = document.createElement("div");
      box.className = "modal-box";
      var h3 = document.createElement("h3");
      h3.textContent = String(title == null ? "" : title);
      var p = document.createElement("p");
      if (opts.html === true) {
        p.innerHTML = String(message == null ? "" : message);
      } else {
        p.textContent = String(message == null ? "" : message);
        // Honour \n separators in plain-text messages (the HQ RHEF
        // dialog uses them to break paragraphs).
        p.style.whiteSpace = "pre-line";
      }
      var actions = document.createElement("div");
      actions.className = "modal-actions";
      var btn = document.createElement("button");
      btn.className = "btn-confirm";
      btn.textContent = "OK";
      actions.appendChild(btn);
      box.appendChild(h3);
      box.appendChild(p);
      box.appendChild(actions);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      // Lock the document scroll while the dialog is open so the page
      // can't slide out from under it on trackpad-flick or pull-to-
      // refresh. Released in _closeOverlay below. Also mark
      // body.modal-open so CSS can hide the feedback FAB cluster (z
      // 9990) which otherwise bleeds on top of the .modal-overlay (z
      // 100). Reviewer flagged both as blockers.
      var _prevHtmlOverflow;
      try {
        _prevHtmlOverflow = document.documentElement.style.overflow || "";
        document.documentElement.style.overflow = "hidden";
        document.body.classList.add("modal-open");
      } catch (_e) {}
      function _closeOverlay() {
        _unregisterCenteredOverlay(overlay);
        overlay.remove();
        try {
          document.documentElement.style.overflow = _prevHtmlOverflow || "";
          // Only release modal-open if nothing else is still open. We
          // count a .modal-overlay or .confirm-modal (without .hidden)
          // or .color-chooser-modal as "still open".
          var stillOpen = document.querySelector(".modal-overlay") ||
                          document.querySelector(".color-chooser-modal") ||
                          document.querySelector(".confirm-modal:not(.hidden)");
          if (!stillOpen) document.body.classList.remove("modal-open");
        } catch (_e) {}
        document.removeEventListener("keydown", _onEscKey);
        overlay.removeEventListener("click", _onBackdropClick);
      }
      function _onEscKey(e) {
        if (e.key === "Escape" || e.key === "Esc") {
          e.preventDefault();
          _closeOverlay();
        }
      }
      function _onBackdropClick(e) {
        // Backdrop = clicks on the overlay itself, NOT on the box
        // inside it. (Clicks inside .modal-box bubble up here but
        // their target is the inner element.)
        if (e.target === overlay) _closeOverlay();
      }
      document.addEventListener("keydown", _onEscKey);
      overlay.addEventListener("click", _onBackdropClick);
      btn.addEventListener("click", _closeOverlay);
    }

    // ── Progress helpers ─────────────────────────────────────────
    function setProgress(pct) {
      progressTrack.classList.add("active");
      progressFill.style.width = pct + "%";
    }

    function hideProgress() {
      progressTrack.classList.remove("active");
      progressFill.style.width = "0%";
    }

    function setStatus(msg, loading) {
      statusMsg.innerHTML = (loading ? '<div class="spinner"></div>' : "") + msg;
    }

    // ── Filter status line ──────────────────────────────────────
    // The Quality timeline (JPG / Raw / RHEF / HQ RHEF stepper) already
    // tells the user which tier is loading / ready / active, with a
    // spinner next to the "Quality" label while anything is in flight.
    // The big "Full-res RHEF rendering…" bar duplicated that signal,
    // so it's now suppressed; errors fall through to showToast() which
    // is the existing transient-error path. Pass-through stub keeps
    // the call sites quiet.
    var _filterStatusTimer = null;
    function updateFilterStatusLine(msg, type) {
      var el = document.getElementById("filterStatusLine");
      if (el) { el.style.display = "none"; el.textContent = ""; el.className = "filter-status-line"; }
      if (type === "error" && msg && typeof showToast === "function") showToast(msg, "error");
      // Announce filter-progress messages to screen readers via the
      // polite aria-live region. The visible status indicator is the
      // Quality timeline above the canvas — sighted users see it
      // there — but AT users wouldn't hear anything otherwise.
      // Filtered to non-empty messages and skipping the redundant
      // "error" path (showToast above already announces those).
      if (msg && type !== "error") {
        var statusRegion = document.getElementById("statusRegion");
        if (statusRegion && statusRegion.textContent !== msg) {
          statusRegion.textContent = msg;
        }
      }
    }
    // Legacy impl preserved so re-enabling the inline bar later is a one-line swap.
    function _legacyUpdateFilterStatusLine(msg, type) {
      var el = document.getElementById("filterStatusLine");
      if (!el) return;
      clearTimeout(_filterStatusTimer);
      if (!msg || type === "hidden") {
        el.style.display = "none";
        el.textContent = "";
        el.className = "filter-status-line";
        return;
      }
      var prefix = type === "loading" ? "\u23f3 " : type === "success" ? "\u2713 " : type === "error" ? "\u26a0 " : "";
      el.textContent = prefix + msg;
      el.className = "filter-status-line " + (type || "");
      el.style.display = "block";
      if (type === "success") {
        _filterStatusTimer = setTimeout(function() {
          el.style.display = "none";
        }, 4000);
      }
    }

    // ── HQ ETA bookkeeping ──────────────────────────────────────
    // The HQ RHEF render runs on the backend (FITS download → log10 →
    // colour LUT → RHEF filter → save PNG) and takes ~90s on a warm
    // FITS cache, longer cold. To make the wait less ambiguous we
    // stamp a start time the moment hqFetching flips on, then tick
    // a "elapsed / estimate" readout into the same loading indicator.
    var _HQ_TYPICAL_SECONDS = 120;  // ~2 min on a warm cache
    var _HQ_LONG_SECONDS = 300;     // 5 min — beyond this we soften the estimate
    var _hqEtaTickHandle = null;
    var _lastHqFetching = false;
    function _formatMmSs(totalSec) {
      totalSec = Math.max(0, Math.round(totalSec));
      var m = Math.floor(totalSec / 60);
      var s = totalSec - m * 60;
      return m + "m " + (s < 10 ? "0" : "") + s + "s";
    }
    function updateRhefLoadingUI() {
      _syncEnhancedNotice();
      var el = document.getElementById("filterLoadingIndicator");
      // HQ ETA: stamp start the first tick we see hqFetching flip on,
      // clear it when we see it flip off.
      if (state.hqFetching && !_lastHqFetching) {
        state._hqStartedAt = Date.now();
      } else if (!state.hqFetching && _lastHqFetching) {
        state._hqStartedAt = null;
      }
      _lastHqFetching = !!state.hqFetching;
      if (el) {
        if (state.rhefFetching || state.hqFetching) {
          el.classList.remove("hidden");
          // Compose the indicator label based on what's running:
          //  • Queue depth > 1 (someone else is rendering ahead of us)
          //    → "Queued · N ahead"
          //  • HQ in flight (depth 0 or 1, our slot)
          //    → "HQ render · elapsed / ~ETA"
          //  • Plain RHEF preview → "Processing…" (fast enough that an
          //    ETA isn't worth the visual churn).
          var qd = state._hqQueueDepth || 0;
          if (state.hqFetching && qd > 1) {
            // qd includes us. "ahead" = qd - 1.
            var ahead = qd - 1;
            el.innerHTML = '<span class="filter-loading-spinner"></span> Queued &middot; ' +
                            ahead + ' ahead';
          } else if (state.hqFetching && state._hqStartedAt) {
            var elapsed = (Date.now() - state._hqStartedAt) / 1000;
            var labelHtml;
            if (elapsed < _HQ_TYPICAL_SECONDS) {
              labelHtml = '<span class="filter-loading-spinner"></span> HQ render · ' +
                          _formatMmSs(elapsed) + ' / ~' + _formatMmSs(_HQ_TYPICAL_SECONDS);
            } else if (elapsed < _HQ_LONG_SECONDS) {
              labelHtml = '<span class="filter-loading-spinner"></span> HQ render · ' +
                          _formatMmSs(elapsed) + ' (still working&hellip;)';
            } else {
              labelHtml = '<span class="filter-loading-spinner"></span> HQ render · ' +
                          _formatMmSs(elapsed) + ' (large jobs can take 3&ndash;5 min)';
            }
            el.innerHTML = labelHtml;
          } else {
            el.innerHTML = '<span class="filter-loading-spinner"></span> Processing&hellip;';
          }
        } else {
          el.classList.add("hidden");
          el.innerHTML = '<span class="filter-loading-spinner"></span> Processing&hellip;';
        }
      }
      // Tick: while HQ is in flight, refresh every second so the
      // elapsed counter advances. Stops itself when hqFetching ends.
      if (state.hqFetching && !_hqEtaTickHandle) {
        _hqEtaTickHandle = setInterval(function() {
          if (!state.hqFetching) {
            clearInterval(_hqEtaTickHandle);
            _hqEtaTickHandle = null;
            return;
          }
          updateRhefLoadingUI();
        }, 1000);
      } else if (!state.hqFetching && _hqEtaTickHandle) {
        clearInterval(_hqEtaTickHandle);
        _hqEtaTickHandle = null;
      }
      // Refresh timeline status so loading/ready badges track the fetch state.
      if (typeof updateFilterTimelineUI === "function") updateFilterTimelineUI();
    }

    // ── Backend Health Check ─────────────────────────────────────
    var healthRetries = 0;
    var MAX_HEALTH_RETRIES = 4;

    function setBannerState(bannerState, title, detail, showActions) {
      backendBanner.className = "backend-banner " + bannerState;
      var iconMap = {
        checking: '<div class="spinner"></div>',
        waking:   '<div class="spinner" style="border-top-color:var(--accent-sun);"></div>',
        online:   '<i class="fas fa-check-circle"></i>',
        offline:  '<i class="fas fa-exclamation-triangle"></i>'
      };
      var actionsHtml = "";
      if (showActions) {
        actionsHtml =
          '<div class="banner-actions">' +
            '<button class="banner-btn" id="bannerRetry"><i class="fas fa-redo"></i> Retry</button>' +
          '</div>';
      }
      backendBanner.innerHTML =
        '<span class="banner-icon">' + (iconMap[bannerState] || "") + '</span>' +
        '<div class="banner-text">' +
          '<strong>' + title + '</strong>' +
          '<small>' + detail + '</small>' +
        '</div>' + actionsHtml;

      if (showActions) {
        var retryBtn = backendBanner.querySelector("#bannerRetry");
        if (retryBtn) {
          retryBtn.addEventListener("click", function() {
            healthRetries = 0;
            checkBackendHealth();
          });
        }
      }
    }

    // CSP notice is now gated on an ACTUAL securitypolicyviolation
    // event firing — persona-sweep finding flagged the old origin-
    // heuristic version as a malware-style banner above the fold for
    // every visitor regardless of whether anything was actually being
    // blocked. Listener stays in the IIFE scope so it can show the
    // notice on the first violation (rare in practice).
    try {
      document.addEventListener("securitypolicyviolation", function _cspOnce() {
        if (cspNotice) cspNotice.classList.remove("hidden");
        document.removeEventListener("securitypolicyviolation", _cspOnce);
      });
    } catch (_e) {}

    // ── Keep the origin awake while someone is editing ───────────
    // The Fly machine scales to zero after a few idle minutes. Editing is
    // entirely client-side, so a user cropping and adjusting for five
    // minutes sends zero requests, the machine stops, and their next HQ
    // render pays a ~20s cold start (or fails outright on a weak link).
    // A cheap /api/health ping on editor entry, repeated while the editor
    // is on screen, keeps it up exactly while a purchase is in progress.
    // ponytail: setInterval + a visibility check, not a service worker.
    var _WARM_INTERVAL_MS = 60000;
    var _warmTimer = null;
    var _lastWarmAt = 0;
    function _warmBackend() {
      if (!API_BASE) return;
      var now = Date.now();
      if (now - _lastWarmAt < 5000) return;   // coalesce bursts
      _lastWarmAt = now;
      // no-store so a cached 200 can't stand in for an actually-awake origin
      fetch(API_BASE + "/api/health", { method: "GET", cache: "no-store" })
        .catch(function () { /* warm-up only — never surface this */ });
      if (_warmTimer) return;
      _warmTimer = setInterval(function () {
        var ed = document.getElementById("editSection");
        var editorVisible = ed && !ed.classList.contains("hidden");
        // Stop pinging once the editor is closed or the tab is backgrounded,
        // so an abandoned tab doesn't hold the machine (and the bill) up.
        if (!editorVisible || document.hidden) {
          clearInterval(_warmTimer);
          _warmTimer = null;
          return;
        }
        _lastWarmAt = Date.now();
        fetch(API_BASE + "/api/health", { method: "GET", cache: "no-store" })
          .catch(function () {});
      }, _WARM_INTERVAL_MS);
    }
    // Returning to a backgrounded tab: re-arm immediately rather than waiting
    // out an interval that was cancelled while hidden.
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      var ed = document.getElementById("editSection");
      if (ed && !ed.classList.contains("hidden")) _warmBackend();
    });

    // ── MH-12: the waking panel and the one retry ────────────────
    // The banner above is hidden by CSS (#backendBanner), so the panel is
    // the visible face of the waking state. It shows only while a render
    // request waits on a sleeping origin, never on the zero-backend landing
    // alone, and it never takes input (pointer-events: none).
    // "About 7 seconds": the production wake measured 7.0 s and 7.5 s on
    // 2026-07-24 (read: vault projects/solar-archive.md, "Cold start: 29.9 s
    // to 7.0 s"). Typical, not promised; no countdown.
    var _WAKING_COPY = {
      waking: "Waking the image server. It sleeps between visits; waking usually takes about 7 seconds.",
      retrying: "The image server was asleep and missed the first request. It is waking now, and your preview will try once more on its own.",
      still: "Still working. The image server is taking longer than usual to wake."
    };
    function _setWakingPanel(sunState, text) {
      var panel = document.getElementById("wakingPanel");
      if (!panel) return;
      var status = document.getElementById("wakingStatus");
      if (status && text) status.textContent = text;
      panel.setAttribute("data-sun-state", sunState);
      panel.setAttribute("aria-hidden", sunState === "hidden" ? "true" : "false");
    }
    function _showWakingPanel() {
      if (!API_BASE) return;
      var panel = document.getElementById("wakingPanel");
      if (!panel) return;
      var img = panel.querySelector("img[data-src]");
      if (img && !img.getAttribute("src")) {
        img.onerror = function () { img.style.display = "none"; };
        img.src = img.getAttribute("data-src");
      }
      var retrying = _wakingRetrying > 0;
      _setWakingPanel(retrying ? "retrying" : "waking", retrying ? _WAKING_COPY.retrying : _WAKING_COPY.waking);
      if (!_wakingStillTimer) {
        _wakingStillTimer = setTimeout(function () {
          _wakingStillTimer = null;
          var st = panel.getAttribute("data-sun-state");
          if (st && st !== "hidden") _setWakingPanel(st, _WAKING_COPY.still);
        }, WAKING_STILL_MS);
      }
    }
    function _hideWakingPanel() {
      if (_wakingStillTimer) { clearTimeout(_wakingStillTimer); _wakingStillTimer = null; }
      _setWakingPanel("hidden");
    }
    function _wakingBegin() {
      _wakingWaits++;
      setTimeout(function () {
        if (_wakingWaits > 0 && _healthChainActive && !state.backendOnline) _showWakingPanel();
      }, WAKING_PANEL_DELAY_MS);
    }
    function _wakingEnd() {
      _wakingWaits = Math.max(0, _wakingWaits - 1);
      if (_wakingWaits === 0 || (state.backendOnline && _wakingRetrying === 0)) _hideWakingPanel();
    }
    function _wakingRetryBegin() { _wakingRetrying++; _showWakingPanel(); }
    function _wakingRetryEnd() { _wakingRetrying = Math.max(0, _wakingRetrying - 1); }
    // Resolves on the next onBackendOnline, rejects on offline or CORS.
    // Starts a health chain unless one is already running.
    function _afterBackendAwake() {
      return new Promise(function (resolve, reject) {
        _onlineWaiters.push({ ok: resolve, fail: reject });
        state.backendOnline = false;
        if (!_healthChainActive) { healthRetries = 0; checkBackendHealth(); }
      });
    }
    function _healthVerdict(online) {
      _healthChainActive = false;
      var waiters = _onlineWaiters;
      _onlineWaiters = [];
      waiters.forEach(function (w) {
        if (online) w.ok(); else w.fail(new Error("The server did not wake."));
      });
      // Online: the editor's own loading UI takes over (the panel fades
      // out). A retry still in flight keeps the panel until it settles.
      if (!online || _wakingRetrying === 0) _hideWakingPanel();
    }

    function checkBackendHealth() {
      _healthChainActive = true;
      setBannerState("checking", "Waking the telescope archive…", "", false);

      // Phase 1: lightweight health endpoint (no heavy app init)
      var abortCtrl = new AbortController();
      var timeout = setTimeout(function() { abortCtrl.abort(); }, HEALTH_TIMEOUT_MS);

      fetch(API_BASE + "/api/health", { method: "GET", mode: "no-cors", signal: abortCtrl.signal })
        .then(function() {
          clearTimeout(timeout);
          // Server is alive — now Phase 2: check if CORS allows us
          return checkCORS();
        })
        .catch(function(err) {
          clearTimeout(timeout);
          healthRetries++;
          if (healthRetries <= MAX_HEALTH_RETRIES) {
            setBannerState("waking",
              "The server sleeps between visits to save energy.",
              "Waking it up takes a few seconds.",
              false
            );
            setTimeout(checkBackendHealth, WAKE_RETRY_DELAY);
          } else {
            onBackendOffline();
          }
        });
    }

    function checkCORS() {
      // Try a real CORS request (OPTIONS preflight + GET) to detect CORS misconfiguration
      var abortCtrl2 = new AbortController();
      var timeout2 = setTimeout(function() { abortCtrl2.abort(); }, 8000);

      return fetch(API_BASE + "/api/health", { method: "GET", signal: abortCtrl2.signal })
        .then(function(resp) {
          clearTimeout(timeout2);
          // If we get here, CORS is properly configured
          cspNotice.classList.add("hidden");
          onBackendOnline();
        })
        .catch(function(err) {
          clearTimeout(timeout2);
          // Server is alive but CORS failed — tell user what to do
          if (err.name === "TypeError" || err.message === "Failed to fetch") {
            onBackendCORSBlocked();
          } else {
            // Some other error — server might still work, try optimistically
            cspNotice.classList.add("hidden");
            onBackendOnline();
          }
        });
    }

    function fetchBuildTime() {
      if (!API_BASE) return;
      fetch(API_BASE + "/api/build-info", { method: "GET" })
        .then(function(r) { return r.json(); })
        .then(function(d) {
          if (!d.built) return;
          var el = document.getElementById("buildTime");
          if (!el) return;
          var dt = new Date(d.built);
          var s = dt.toLocaleString("en-US", {
            timeZone: "America/Denver",
            year: "numeric", month: "2-digit", day: "2-digit",
            hour: "2-digit", minute: "2-digit",
            hour12: false,
            timeZoneName: "short"
          });
          el.textContent = "Built: " + s;
        })
        .catch(function() {});
    }

    // ── "Behind the image" credits modal ─────────────────────────
    // Reframed from a dry citation list to a "meet the institutes &
    // infrastructure working behind the scenes" tour, with every named
    // body linked to its canonical site (new tab). Surfaced two ways:
    // the footer "Data credits" link, and an auto-popup the first time
    // a user enters the editor after selecting a variant (buys time
    // while the HQ render finishes). `lead` prepends the wait-context
    // line for the popup; the footer view omits it.
    function _dataCreditsHtml(lead) {
      function L(url, text) {
        return '<a href="' + url + '" target="_blank" rel="noopener">' + text + '</a>';
      }
      var NASA  = L("https://www.nasa.gov/", "NASA");
      var SDO   = L("https://sdo.gsfc.nasa.gov/", "Solar Dynamics Observatory (SDO)");
      var AIA   = L("https://aia.lmsal.com/", "Atmospheric Imaging Assembly (AIA)");
      var JSOC  = L("http://jsoc.stanford.edu/", "Joint Science Operations Center");
      var VSO   = L("https://virtualsolar.org/", "Virtual Solar Observatory");
      var HV    = L("https://www.helioviewer.org/", "Helioviewer Project");
      var LEMEN = L("https://ui.adsabs.harvard.edu/abs/2012SoPh..275...17L/abstract", "Lemen et al. 2012");
      var GILLY = L("https://doi.org/10.1007/s11207-025-02578-x", "Gilly & Cranmer 2025");
      return '<div style="text-align:left;font-size:0.85rem;line-height:1.55;">' +
          (lead ? '<p style="margin-bottom:14px;">' + lead + '</p>' : '') +
          '<p style="margin-bottom:6px;"><strong>The Sun, observed</strong></p>' +
          '<p style="margin-bottom:14px;color:var(--text-secondary);">Your image comes from ' + NASA + "'s " + SDO + ', which carries the ' + AIA + ' — the instrument photographing the Sun around the clock.</p>' +
          '<p style="margin-bottom:6px;"><strong>From space to your screen</strong></p>' +
          '<p style="margin-bottom:14px;color:var(--text-secondary);">Full-resolution frames (Original / Filtered / HQ&nbsp;Filtered) are archived at the ' + JSOC + ' at Stanford and delivered through the ' + VSO + '. Instant previews are rendered by the ' + HV + '.</p>' +
          '<p style="margin-bottom:6px;"><strong>The science</strong></p>' +
          '<p style="margin-bottom:14px;color:var(--text-secondary);">Instrument: ' + LEMEN + ' (Sol. Phys. 275, 17). RHEF processing: ' + GILLY + ' (Sol. Phys. 300, 174).</p>' +
          '<p style="margin-bottom:0;font-size:0.8rem;color:var(--text-dim);">' + CITATIONS.SDO_ACK + ' Not affiliated; no endorsement implied.</p>' +
        '</div>';
    }
    // {html:true}: body is fully developer-authored markup.
    function showDataCredits(title, lead) {
      showInfo(title || "Behind the image", _dataCreditsHtml(lead), { html: true });
    }
    // Auto-surface ONCE PER USER (not per session) the first time the
    // user enters the editor after picking a variant. Persists dismissal
    // in localStorage so repeat visitors aren't gated by the wall of
    // text every time. All three friction-audit agents flagged this as a
    // forced gate — the footer "Data credits" link below stays as the
    // discoverable surface for anyone who wants to read it later.
    var _DATA_CREDITS_DISMISS_KEY = "sunback.dataCredits.dismissed";
    var _dataCreditsShownThisSession = false;
    function _dataCreditsAlreadyDismissed() {
      try { return localStorage.getItem(_DATA_CREDITS_DISMISS_KEY) === "1"; }
      catch (_e) { return false; }
    }
    function maybeShowDataCredits() {
      // NON-BLOCKING inline card, not a modal (audit §6.5, executed
      // 2026-08-09): the modal version intercepted the primary CTA,
      // locked scrolling, and with the HQ auto-start it fired on every
      // first editor entry. Same content, same credits, zero
      // interception — appended at the end of the editor section.
      // Closing it dismisses permanently (same localStorage key).
      if (_dataCreditsShownThisSession) return;
      if (_dataCreditsAlreadyDismissed()) return;
      var host = document.getElementById("editSection");
      if (!host) return;
      _dataCreditsShownThisSession = true;
      var card = document.createElement("aside");
      card.className = "data-credits-card";
      card.setAttribute("aria-label", "Behind the scenes: data credits");
      card.innerHTML =
        '<button type="button" class="data-credits-card-close" aria-label="Dismiss and don’t show again">&#x2715;</button>' +
        '<div class="data-credits-card-title"><i class="fas fa-satellite" aria-hidden="true"></i> Behind the scenes, while your image renders</div>' +
        _dataCreditsHtml("Your high-resolution solar image is prepared from real NASA data. Meet the institutes and infrastructure making it possible:");
      host.appendChild(card);
      var closeBtn = card.querySelector(".data-credits-card-close");
      if (closeBtn) closeBtn.addEventListener("click", function () {
        try { localStorage.setItem(_DATA_CREDITS_DISMISS_KEY, "1"); } catch (_e) {}
        card.remove();
      });
    }
    (function() {
      var link = document.getElementById("dataCreditsLink");
      if (!link) return;
      link.addEventListener("click", function(e) {
        e.preventDefault();
        showDataCredits();
      });
    })();

    function onBackendOnline() {
      state.backendOnline = true;
      _healthVerdict(true);
      fetchBuildTime();
      // No user-visible "connected" banner: a visitor who never saw a
      // problem doesn't need to be told everything is fine. Collapse
      // whatever state the banner was in (checking/waking) immediately.
      backendBanner.style.transition = "opacity 0.5s ease, max-height 0.5s ease";
      backendBanner.style.opacity = "0";
      backendBanner.style.maxHeight = "0";
      backendBanner.style.overflow = "hidden";
      backendBanner.style.padding = "0 18px";
      backendBanner.style.marginBottom = "0";
    }

    function onBackendCORSBlocked() {
      state.backendOnline = false;
      _healthVerdict(false);
      cspNotice.classList.remove("hidden");
      console.warn("[backend] CORS blocked: origin not in ALLOWED_ORIGINS.");
      setBannerState("offline",
        "We can't reach the image archive from this page right now.",
        "Try refreshing in a minute.",
        true
      );
    }

    function onBackendOffline() {
      state.backendOnline = false;
      _healthVerdict(false);
      console.warn("[backend] " + API_BASE + " is not accepting connections.");
      setBannerState("offline",
        "We can't reach the archive right now.",
        "It usually wakes within a minute; try again shortly.",
        true
      );
    }

    function showFileProtocolBanner() {
      state.backendOnline = false;
      setBannerState("offline",
        "Viewing from a local file (file://)",
        "Browsers cannot connect to a backend from file://. To use the app: (1) Run a local server in the api folder — e.g. " +
        "python -m http.server 8000 — then open http://localhost:8000, or (2) Use your deployed URL once it's live. " +
        "To point this page at a deployed backend, add ?api=YOUR_BACKEND_URL to the address bar.",
        true
      );
      var retryBtn = backendBanner.querySelector("#bannerRetry");
      if (retryBtn) {
        retryBtn.textContent = "";
        retryBtn.innerHTML = '<i class="fas fa-info-circle"></i> How to run locally';
        retryBtn.onclick = function() {
          // {html:true}: dev-authored markup (br, code, anchor).
          showInfo("Run a local server",
            "In a terminal, go to the folder containing index.html (the api folder) and run:<br><br>" +
            "<code>python -m http.server 8000</code><br><br>" +
            "Then open <a href=\"http://localhost:8000\" target=\"_blank\" rel=\"noopener\">http://localhost:8000</a> in your browser.",
            { html: true }
          );
        };
      }
    }

    // Run health check on load (skip when viewing from file with no ?api=)
    if (isFileProtocol && !API_BASE) {
      showFileProtocolBanner();
    } else if (API_BASE) {
      checkBackendHealth();
    }

    // ── Mid-session "backend crashed" banner ────────────────────────
    // The page-load health check above catches a dead-on-arrival
    // backend, but won't surface anything when the backend crashes
    // DURING use (OOM mid-render is the common case on Render's
    // 2 GB tier). Without this, users see a clicked button do
    // nothing — no console message, no toast, no recourse.
    //
    // Wrap window.fetch so any /api/* response that's 5xx or a
    // network error re-surfaces the existing offline banner with a
    // concrete error string. Throttled so a single bad render
    // doesn't spam the banner ten times across the parallel
    // requests that follow.
    var _backendCrashLastShownAt = 0;
    var _BACKEND_CRASH_THROTTLE_MS = 15000;
    function _surfaceBackendCrash(detail) {
      var now = Date.now();
      if (now - _backendCrashLastShownAt < _BACKEND_CRASH_THROTTLE_MS) return;
      _backendCrashLastShownAt = now;
      // Operator detail (status code, failing path) is for the console
      // only; the banner below stays in plain customer language.
      if (detail) console.warn("[backend]", detail);
      // Un-hide the banner in case onBackendOnline collapsed it.
      backendBanner.style.opacity = "";
      backendBanner.style.maxHeight = "";
      backendBanner.style.overflow = "";
      backendBanner.style.padding = "";
      backendBanner.style.marginBottom = "";
      setBannerState("offline",
        "Something went wrong on our end.",
        "Give it a minute and try again.",
        true);
      state.backendOnline = false;
    }
    (function _wrapFetchForCrashDetection() {
      if (!window.fetch || typeof window.fetch !== "function") return;
      var _origFetch = window.fetch;
      window.fetch = function (input, init) {
        var urlStr = typeof input === "string" ? input : (input && input.url) || "";
        var isOurApi = API_BASE &&
                       (urlStr.indexOf(API_BASE) === 0 ||
                        urlStr.indexOf("/api/") === 0 ||
                        urlStr.indexOf("/asset/") === 0);
        return _origFetch.call(this, input, init).then(function (resp) {
          if (isOurApi && resp.status >= 500 && resp.status < 600) {
            _surfaceBackendCrash("Server returned " + resp.status + " on " +
              (urlStr.split("?")[0] || "an API call") + ".");
          }
          return resp;
        }).catch(function (err) {
          // Network errors (TypeError "Failed to fetch", AbortError on
          // long-running pipelines we cancelled, etc.). Only surface
          // for "Failed to fetch" — AbortError is user-initiated.
          if (isOurApi && err && err.name !== "AbortError" &&
              String(err).indexOf("Failed to fetch") !== -1) {
            _surfaceBackendCrash("Network error reaching " +
              (urlStr.split("?")[0] || "the backend") + ".");
          }
          throw err;
        });
      };
    })();

    // ── Fetch helpers (with timeout) ─────────────────────────────
    var currentAbort = null;

    function fetchWithTimeout(url, options, timeoutMs) {
      timeoutMs = timeoutMs || FETCH_TIMEOUT_MS;
      var abortCtrl = new AbortController();
      currentAbort = abortCtrl;
      var merged = Object.assign({}, options || {}, { signal: abortCtrl.signal });
      var timer = setTimeout(function() { abortCtrl.abort(); }, timeoutMs);

      return fetch(url, merged)
        .then(function(resp) {
          clearTimeout(timer);
          return resp;
        })
        .catch(function(err) {
          clearTimeout(timer);
          if (err.name === "AbortError") {
            throw new Error("Request timed out after " + Math.round(timeoutMs / 1000) + "s — the backend may be down or overloaded.");
          }
          // Network error — probably backend is offline. Customer-facing
          // message never names API_BASE or infra state (Tier 1 polish
          // sweep, 2026-08-15 — same fix as the banner family below);
          // operator detail goes to the console only.
          if (err.message === "Failed to fetch" || err.message === "NetworkError when attempting to fetch resource.") {
            console.warn("[fetchWithTimeout] network error reaching " + API_BASE, err);
            var netErr = new Error(
              "We can't reach the archive right now. It usually wakes within a minute; try again shortly."
            );
            netErr.wakeNetwork = true;   // MH-12: earns the one retry (api/waking.js)
            throw netErr;
          }
          throw err;
        });
    }

    function postJSON(url, data, timeoutMs) {
      return fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      }, timeoutMs).then(function(resp) {
        if (!resp.ok) {
          return resp.text().then(function(t) {
            var detail = t;
            var code = null;
            try {
              var parsed = JSON.parse(t);
              detail = parsed.detail || parsed.message || t;
              code = typeof parsed.code === "string" ? parsed.code : null;
            } catch (_e) { /* use raw text */ }
            if (!code) throw new Error("HTTP " + resp.status + ": " + detail);
            // MH-16 envelope: buyer text in the message, operator detail
            // on the error and in the console only.
            console.warn("[api] " + resp.status + " " + code + ": " + detail);
            var err = new Error(buyerMessage(code));
            err.code = code;
            err.httpStatus = resp.status;
            err.detail = detail;
            throw err;
          });
        }
        return resp.json();
      });
    }

    // deadlineMs bounds the whole poll loop, not one request. Without it a
    // backend that stays "processing" (or a link that keeps timing out one
    // request at a time) spins the spinner forever — the tester sat at
    // "HQ RENDER · 0m54s" with nothing ever resolving.
    function pollStatus(url, onUpdate, deadlineMs) {
      deadlineMs = deadlineMs || HQ_POLL_DEADLINE_MS;
      var started = Date.now();
      return new Promise(function(resolve, reject) {
        // Task status lives in the server process's memory. If the server
        // restarts mid-render (deploy, scale-to-zero stop), the task id is
        // gone and every poll returns status "unknown" forever — without
        // this counter the spinner would never resolve. A few consecutive
        // unknowns ⇒ reject with a transient-looking message so the
        // caller's silent-retry path re-POSTs the generation (cheap: the
        // render is served from cache if the file survived).
        var unknownStreak = 0;
        var _pollTick = 0;   // drives the backoff below
        (function tick() {
          if (Date.now() - started >= deadlineMs) {
            // MH-16: HQ timeouts carry their own code and buyer message;
            // the operator text goes to the console.
            console.warn("[pollStatus] rendering timed out after " + Math.round(deadlineMs / 60000) + " min");
            var hqErr = new Error(buyerMessage("hq_timeout"));
            hqErr.code = "hq_timeout";
            reject(hqErr);
            return;
          }
          fetchWithTimeout(url, { method: "GET" }, 15000)
            .then(function(r) { return r.json(); })
            .then(function(data) {
              if (onUpdate) onUpdate(data);
              if (data.status === "completed" || data.status === "failed") {
                resolve(data);
              } else if (data.status === "unknown" && ++unknownStreak >= 4) {
                reject(new Error("Server restarted mid-render (task lost) — request timed out"));
              } else {
                if (data.status !== "unknown") unknownStreak = 0;
                setTimeout(tick, _pollDelay(_pollTick++));
              }
            })
            .catch(function(err) {
              // Flaky link: one dropped poll shouldn't kill the job. Keep
              // polling until the deadline, then give up honestly.
              if (Date.now() - started < deadlineMs) setTimeout(tick, Math.max(3000, _pollDelay(_pollTick++)));
              else reject(err);
            });
        })();
      });
    }

    // Legacy btnPreview/btnGenerate/btnHQ click handlers and the
    // startHqGeneration helper that only served them were removed — the
    // corresponding buttons were dropped from index.html when the workflow
    // collapsed into the filter radio + product-tile flow. startHqFilterGeneration
    // remains and covers the live HQ-RHEF path.

    /**
     * Start full-resolution image generation for the given format (jpg, raw, or rhef).
     * format defaults to state.editorFilter. On completion, sets hqFilterImage and hqFormat.
     *
     * Beta testers reported intermittent HQ failures (Helioviewer upstream
     * blips, cold-start timeouts). On the first attempt, transient errors
     * (network / 5xx / timeout) trigger a silent retry after 1.5 s backoff.
     * Hard errors (bad input, backend-logic failures) fall through to the
     * user-facing toast on the first attempt so real issues stay visible.
     */
    function startHqFilterGeneration(date, wavelength, format, _attempt, tok) {
      format = format || state.editorFilter || "rhef";
      _attempt = _attempt || 1;
      if (tok == null) tok = _selToken;

      var cacheKey = date + "T" + _solarTimeValue() + "_" + wavelength + "_hq_" + format;

      // Dedup: only skip when the in-flight job is for THIS exact selection.
      // Previously any in-flight HQ blocked a new one, so a job started for
      // the old wavelength both kept running and prevented the new one — the
      // stale render then won the canvas.
      if (_attempt === 1 && state.hqFetching && state._hqJobKey === cacheKey) return Promise.resolve();
      state._hqJobKey = cacheKey;
      var cached = hqCache[cacheKey];
      if (cached && cached.imageObj) {
        state.hqFilterImage = cached.imageObj;
        state.hqFormat = format;
        _hqApplyUpgrade(format);
        // STRESS-012: suppress the HQ-ready toast if the vibe was
        // activated <1500ms ago — the "X Å loaded!" toast is still
        // on screen and the agent reported the wording was confusing.
        if (!state._lastVibeActivatedAt || (Date.now() - state._lastVibeActivatedAt) > 1500) {
          showToast("Full-resolution Enhanced image ready!", "success");
        }
        return Promise.resolve(cached.imageObj);
      }

      state.hqFetching = true;
      if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
      if (_attempt === 1) setProgress(10);
      updateFilterStatusLine(
        _attempt > 1
          ? "Full-res Filtered retrying\u2026 (previous attempt failed)"
          : "Full-res Filtered generating in background (may take ~2 min)\u2026",
        "loading"
      );

      return postJSON(API_BASE + "/api/generate", {
        date: date,
        time: _solarTimeValue(),
        wavelength: wavelength,
        mission: "SDO",
        detector: "AIA",
        format: format
      }, 180000).then(function(res) {
        if (!res.task_id || !res.status_url) throw new Error("HQ task failed to start");
        var statusUrl = API_BASE + res.status_url;
        setProgress(30);
        return pollStatus(statusUrl, function(data) {
          _recordQueueDepth(data);
          if (data.status === "queued") {
            setProgress(35);
            // Inline status bar is suppressed; updateRhefLoadingUI()
            // surfaces "Queued \u00b7 N ahead" via _recordQueueDepth above.
          } else if (data.status === "started" || data.status === "processing") {
            setProgress(50);
            updateFilterStatusLine("Full-res Enhanced rendering\u2026", "loading");
          }
        });
      }).then(function(result) {
        if (_selStale(tok)) throw _staleJob();
        if (result.status === "completed" && result.image_url) {
          var hqUrl = result.image_url.startsWith("/") ? API_BASE + result.image_url : result.image_url;
          setProgress(85);
          updateFilterStatusLine("Loading full-res RHEF image\u2026", "loading");
          return loadImage(hqUrl).then(function(img) {
            // Cache regardless — the bytes are good even if the user moved on.
            hqCache[cacheKey] = { url: hqUrl, imageObj: img };
            if (_selStale(tok)) throw _staleJob();
            state.hqFilterImage = img;
            state.hqFormat = format;
            state.hqFetching = false;
            state._hqJobKey = null;
            // Mark HQ as ready for the print-quality gate + checkout
            // image path. Previously only the checkout poll set these,
            // so a user who let HQ finish in the background and then hit
            // "Generate real mockup" got a false "HQ still rendering"
            // warning (state.hqReady was stale-false even though the
            // finished image was sitting in hqCache). These reset to
            // false on date/wavelength change (see the preview reload).
            state.hqReady = true;
            state.hqImageUrl = hqUrl;
            if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
            hqCache[cacheKey] = { url: hqUrl, imageObj: img };
            setProgress(100);
            hideProgress();
            updateFilterStatusLine("Full-res Enhanced ready!", "success");
            _hqApplyUpgrade(format);
            if (typeof maybeAutoAdvanceFilter === "function") maybeAutoAdvanceFilter();
            if (!state._lastVibeActivatedAt || (Date.now() - state._lastVibeActivatedAt) > 1500) {
              showToast("Full-resolution Enhanced image ready! \u2728", "success");
            }
            return img;
          });
        }
        throw new Error(result.message || "HQ generation failed");
      }).catch(function(err) {
        // Superseded by a newer selection: leave the newer job's state alone
        // and say nothing — this is not a user-visible failure.
        if (err && err._stale) return null;
        if (_selStale(tok)) return null;
        var msg = (err && err.message) || String(err);
        var isTransient =
          /Failed to fetch|NetworkError|timeout|timed out|5\d\d|bad gateway|service unavailable/i.test(msg) ||
          // MH-16: coded errors carry buyer text, so classify them by status and code.
          !!(err && (err.httpStatus >= 500 || err.code === "hq_timeout"));
        if (_attempt < 2 && isTransient) {
          // Silent one-shot retry: keep state.hqFetching true so the UI
          // continues showing the generating state; schedule a retry after a
          // short backoff so we don't hammer the same flaky endpoint.
          return new Promise(function(resolve, reject) {
            setTimeout(function() {
              if (_selStale(tok)) { resolve(null); return; }
              startHqFilterGeneration(date, wavelength, format, _attempt + 1, tok)
                .then(resolve, reject);
            }, 1500);
          });
        }
        // Terminal failure. HQ is its own tier: clear ONLY HQ state so the
        // JPG / Raw / Filtered images that already landed stay ready and
        // usable (tester saw all four tiers strand on a single HQ failure).
        // The HQ step falls back to "locked", and tapping it retries.
        state.hqFetching = false;
        state._hqJobKey = null;
        if (typeof updateRhefLoadingUI === "function") updateRhefLoadingUI();
        if (typeof updateFilterTimelineUI === "function") updateFilterTimelineUI();
        hideProgress();
        updateFilterStatusLine("HQ generation failed: " + msg, "error");
        showToast(err && err.code
          ? msg + " Tap \u201cEnhanced\u201d to try again."
          : "HQ failed: " + msg + ". Tap \u201cEnhanced\u201d to retry.", "error");
        // Resolve rather than reject: HQ is a background upgrade, and an
        // unhandled rejection here used to look like a hung app.
        return null;
      });
    }

    /**
     * When HQ for a given format arrives (from cache or freshly generated), upgrade the canvas
     * to "hq_rhef" if the user is currently viewing the base RHEF or the HQ RHEF filter.
     * For any other active filter, switch to hq_rhef so the user can see the HQ.
     * The user can always switch back to other filters (JPG, raw, RHEF) - those previews
     * remain available in memory.
     */
    function _hqApplyUpgrade(format) {
      // Don't jump to HQ Filtered while the forced quality cycle is staging
      // Preview → Original → Filtered — it would skip those tiers (pre-warmed
      // vibes have HQ cached and would otherwise snap to it in <1s). Just mark
      // it ready in the timeline; the cycle promotes to HQ itself when it ends.
      if (state._forcedCycleActive) { updateFilterTimelineUI(); return; }
      // Always upgrade to hq_rhef when HQ arrives - the HQ is the premium view
      state.editorFilter = "hq_rhef";
      renderCanvas();
      _syncFilterToggleUI("hq_rhef");
      updateMockupDisplay();
    }

    // ── Load image with CORS proxy fallback ──────────────────────
    function loadImage(url) {
      // Same stalled-<img> hazard as the preview loader: no timeout meant a
      // hung image download pinned hqFetching=true forever.
      var timer = null;
      var p = new Promise(function(resolve, reject) {
        timer = setTimeout(function() {
          reject(new Error("Image download stalled — check your connection and retry."));
        }, IMG_LOAD_TIMEOUT_MS);
        var img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = function() { resolve(img); };
        img.onerror = function() {
          // Retry without crossOrigin
          var img2 = new Image();
          img2.onload = function() { resolve(img2); };
          img2.onerror = function() { reject(new Error("Failed to load image")); };
          img2.src = url;
        };
        img.src = url;
      });
      var clear = function() { clearTimeout(timer); };
      p.then(clear, clear);
      return p;
    }

    // ── Timestamp caption helpers ─────────────────────────────
    // Builds the user-facing caption: "21 April 2026 · 12:00 UTC · 171 Å".
    // Date is parsed from the picker (an ISO yyyy-mm-dd string), formatted
    // with the locale's full month name; time is fixed at 12:00 UTC because
    // every fetch path in the app is anchored there. Wavelength comes from
    // the active state.wavelength. Returns "" if any required piece is
    // missing rather than emitting half a caption.
    var _MONTH_NAMES = [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];
    function _composeTimestampCaption() {
      var dateInputEl = document.getElementById("solarDate");
      var dateStr = dateInputEl ? dateInputEl.value : "";
      var wl = state.wavelength;
      if (!dateStr || !wl) return "";
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
      if (!m) return "";
      var year = parseInt(m[1], 10);
      var month = parseInt(m[2], 10);
      var day = parseInt(m[3], 10);
      var monthName = _MONTH_NAMES[month - 1] || ("Month " + month);
      // Day-first reads more like a print caption than ISO ordering ("21
      // April 2026" vs "April 21, 2026"). · = mid-dot separator.
      return day + " " + monthName + " " + year + " · 12:00 UTC · " + wl + " Å";
    }

    function renderCanvas() {
      if (!state.originalImage) return;
      // Re-entry guard. renderCanvas ends with refreshLivePreview(), which can
      // call drawProductMockup() → getCleanCanvasSnapshot() → renderCanvas()
      // recursively. That cascade was the reason slider drags bogged down to
      // ~1 fps: each frame was doing 3+ full renders plus a live-preview loop
      // on each of them. Bailing on recursion means the inner snapshot still
      // copies from the already-drawn solarCanvas — it just doesn't redraw.
      if (state._renderInProgress) return;
      state._renderInProgress = true;
      try {
        _renderCanvasInner();
      } finally {
        state._renderInProgress = false;
      }
    }
    function _renderCanvasInner() {
      var img;
      var fmt = state.editorFilter;
      // Each tier resolves to the IMAGE THAT TIER ACTUALLY REPRESENTS, never
      // upgrading silently. Earlier code auto-upgraded "rhef" to hqFilterImage
      // when HQ was loaded, which made RHEF and HQ RHEF render byte-identical
      // and hid the quality progression — beta tester reported "they look
      // the same even at max zoom." Now: each tier shows its own source, and
      // hq_rhef falls back to rhef only as a placeholder while HQ is still
      // generating (the timeline status shows it as Loading in that case).
      if (fmt === "jpg") img = state.jpgImage || state.originalImage;
      else if (fmt === "raw") img = state.rawBackendImage || state.jpgImage || state.originalImage;
      else if (fmt === "rhef") img = state.rhefImage || state.jpgImage || state.originalImage;
      else if (fmt === "hq_rhef") {
        if (state.hqFilterImage && state.hqFormat === "rhef") img = state.hqFilterImage;
        else img = state.rhefImage || state.jpgImage || state.originalImage;
      }
      else img = state.originalImage;
      var _wasEnh = state._drawnEnhanced;
      state._drawnEnhanced = !!img && (img === state.rhefImage || img === state.hqFilterImage);
      _syncEnhancedNotice();
      if (_wasEnh !== state._drawnEnhanced) _syncObservationCard();
      var ctx = solarCanvas.getContext("2d");

      var ref = state.originalImage;
      var refW = ref.naturalWidth;
      var refH = ref.naturalHeight;
      var rotated = (state.rotation % 180 !== 0);
      var refCW = rotated ? refH : refW;
      var refCH = rotated ? refW : refH;

      // Fixed frame: canvas is the frame (product ratio when selected, else full ref). Image pans/zooms behind it.
      var cw = refCW;
      var ch = refCH;
      var product = state.selectedProduct ? PRODUCTS.find(function(p) { return p.id === state.selectedProduct; }) : null;
      var effectiveAR = getEffectiveAspectRatio(product);
      if (product && effectiveAR && effectiveAR.w && effectiveAR.h) {
        var R = effectiveAR.w / effectiveAR.h;
        if (R >= refCW / refCH) {
          cw = refCW;
          ch = Math.max(1, Math.floor(refCW / R));
        } else {
          ch = refCH;
          cw = Math.max(1, Math.floor(refCH * R));
        }
      }

      // ── Canvas-resolution bump when HQ is the active source ──────────
      // Without this, an HQ image (e.g. 4096×4096) gets downsampled back to
      // preview resolution because the canvas is sized to originalImage's
      // dimensions (~512 px). The HQ detail is therefore invisible at any
      // zoom level. Solution: when the active img is meaningfully bigger
      // than the originalImage reference, scale the canvas (and pan/ref
      // coords) up so the user sees the actual HQ pixels. Capped at 1536 px
      // longest side during interactive edits so slider perf stays usable —
      // export bypasses the cap via state._fullResRender.
      var iw = img.naturalWidth;
      var ih = img.naturalHeight;
      var canvasScale = 1;
      var imgIsHQ = (img && img !== state.originalImage && img !== state.jpgImage
                       && img.naturalWidth > refCW * 1.25);
      if (imgIsHQ) {
        var MAX_DIM = state._fullResRender
          ? Math.max(img.naturalWidth, img.naturalHeight)
          : 1536;
        canvasScale = Math.min(img.naturalWidth / refCW, MAX_DIM / Math.max(refCW, refCH));
        canvasScale = Math.max(1, canvasScale);
      }
      // Stash so pan-drag handler (which works in canvas-pixel coords) can
      // convert deltas back to ref-space when canvas != ref size.
      state._canvasScale = canvasScale;
      // Apply scale to all logical-space dims used downstream. Persisted
      // state.panX/panY remain in REF space; we just project them into the
      // current canvas-pixel space here.
      cw    = Math.round(cw    * canvasScale);
      ch    = Math.round(ch    * canvasScale);
      refCW = refCW * canvasScale;
      refCH = refCH * canvasScale;

      solarCanvas.width = cw;
      solarCanvas.height = ch;
      ctx.clearRect(0, 0, cw, ch);

      var zoom = (state.cropZoom || 100) / 100;
      var panX = (state.panX != null ? state.panX : (refCW / canvasScale) / 2) * canvasScale;
      var panY = (state.panY != null ? state.panY : (refCH / canvasScale) / 2) * canvasScale;

      // Image moves behind fixed frame: ref (panX, panY) at canvas center, scale zoom.
      ctx.save();
      ctx.translate(cw / 2, ch / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-panX, -panY);
      ctx.translate(refCW / 2, refCH / 2);
      ctx.rotate((state.rotation * Math.PI) / 180);
      ctx.scale(state.flipH ? -1 : 1, state.flipV ? -1 : 1);
      ctx.translate(-refCW / 2, -refCH / 2);
      var scaleImg = Math.max(refCW / iw, refCH / ih);
      // Helioviewer-sourced JPG covers 3 000 arcsec of sky; FITS-derived
      // raw/rhef cover the AIA full disk (4 096 px × 0.6 arcsec/px = 2 458
      // arcsec). Scale the JPG up so the solar disk is the same physical size
      // in every tier, or the framing visibly jumps as tiers land.
      //
      // Keyed off the image ACTUALLY being drawn, not the tier name: since the
      // Preview tier was folded into Original (diptych, 2026-07-25), fmt ===
      // "raw" legitimately draws state.jpgImage as its instant first-paint. The
      // old `fmt === "jpg"` test missed that, so the fast paint rendered the
      // disk 22 % small and it visibly grew — clipping at the bottom of the
      // circular clock — the moment the FITS/HQ frame replaced it. (Conner,
      // 2026-07-26: "the HQ image is cropped before the bottom of the clock".)
      if (fmt === "jpg" || (img && img === state.jpgImage)) {
        scaleImg *= 3000 / (4096 * 0.6); // ≈ 1.220
      }
      var drawW = iw * scaleImg;
      var drawH = ih * scaleImg;
      ctx.drawImage(img, 0, 0, iw, ih, (refCW - drawW) / 2, (refCH - drawH) / 2, drawW, drawH);
      ctx.restore();

      // Determine whether this is a round product — needed both by the pixel loop
      // (for vignette centering) and by the circular-clip code below. Originally
      // wall_clock was the only round product, but user-requested products with
      // `printShape === "circle"` (e.g. the pet-leash button print) need the
      // same treatment, so we now check the resolved product's shape flag too.
      var isCircularProduct = (state.selectedProduct === "wall_clock") ||
        (product && product.printShape === "circle");

      // Apply brightness/contrast/saturation via pixel manipulation.
      //
      // The pixel loop is O(width × height). We previously ran it on a 1/4-
      // linear / 1/16-pixel offscreen work canvas during interactive edits,
      // but the upscale blur was visibly coarse (beta feedback: "I'd leave
      // as a customer"). Disabled by default now — the recursion fix on
      // renderCanvas was doing most of the heavy lifting anyway. Flip
      // ENABLE_INTERACTIVE_DOWNSAMPLE back to true if a large canvas reveals
      // latency that the cheap paths can't cover.
      var ENABLE_INTERACTIVE_DOWNSAMPLE = false;
      var needsPixelWork = state.brightness !== 0 || state.contrast !== 0 ||
                           state.saturation !== 100 || state.inverted || state.vignette > 0 ||
                           (state.cropEdgeFeatherX || 0) > 0 || (state.cropEdgeFeatherY || 0) > 0 ||
                           (state.hue || 0) !== 0;
      if (needsPixelWork) {
        var useDownsampled = ENABLE_INTERACTIVE_DOWNSAMPLE && !state._fullResRender;
        var workCw = cw, workCh = ch;
        var workCtx = ctx;
        var workCanvas = null;
        if (useDownsampled) {
          workCw = Math.max(1, Math.round(cw / 4));
          workCh = Math.max(1, Math.round(ch / 4));
          workCanvas = document.createElement("canvas");
          workCanvas.width = workCw;
          workCanvas.height = workCh;
          workCtx = workCanvas.getContext("2d");
          // Downsample the current (pre-effect) main canvas into the work
          // canvas. The browser's built-in bilinear scale is GPU-accelerated
          // and essentially free compared to the per-pixel JS below.
          workCtx.drawImage(solarCanvas, 0, 0, workCw, workCh);
        }
        var imageData = workCtx.getImageData(0, 0, workCw, workCh);
        var d = imageData.data;
        var br = state.brightness;
        var co = state.contrast / 100;
        var factor = (259 * (co * 255 + 255)) / (255 * (259 - co * 255));
        var sat = state.saturation / 100;
        // Hue rotation — rotate the chroma vector around the luma axis.
        // Pre-compute the YIQ rotation matrix so the per-pixel inner
        // loop only does six multiply-adds. Skip the work entirely when
        // hue is 0 (the common case).
        var hueDeg = state.hue || 0;
        var applyHue = (hueDeg % 360) !== 0;
        var hueCos = applyHue ? Math.cos(hueDeg * Math.PI / 180) : 1;
        var hueSin = applyHue ? Math.sin(hueDeg * Math.PI / 180) : 0;
        // Standard YIQ→RGB hue-rotation matrix, derived offline.
        var hrr = 0.213 + 0.787 * hueCos - 0.213 * hueSin;
        var hrg = 0.715 - 0.715 * hueCos - 0.715 * hueSin;
        var hrb = 0.072 - 0.072 * hueCos + 0.928 * hueSin;
        var hgr = 0.213 - 0.213 * hueCos + 0.143 * hueSin;
        var hgg = 0.715 + 0.285 * hueCos + 0.140 * hueSin;
        var hgb = 0.072 - 0.072 * hueCos - 0.283 * hueSin;
        var hbr = 0.213 - 0.213 * hueCos - 0.787 * hueSin;
        var hbg = 0.715 - 0.715 * hueCos + 0.715 * hueSin;
        var hbb = 0.072 + 0.928 * hueCos + 0.072 * hueSin;

        // Vignette params — always pinned to canvas centre so the radius stays
        // consistent regardless of pan position. Uses workCw/workCh so the
        // effect scales 1:1 with the downsampled work canvas.
        var applyVignette = state.vignette > 0;
        var cx = workCw / 2;
        var cy = workCh / 2;
        var maxR;
        if (isCircularProduct) {
          // inscribed circle radius — vignette slider maps within the round print area
          maxR = Math.min(workCw, workCh) / 2;
        } else {
          // distance from canvas centre to the farthest corner
          maxR = Math.sqrt(cx * cx + cy * cy);
        }
        // vignetteRadius: at 0 => no effect, at 100 => very tight circle
        // We map slider 0–100 to radius factor 1.0–0.1
        var radiusFactor = 1.0 - (state.vignette / 100) * 0.9;
        var vigR = maxR * radiusFactor;
        // vignetteWidth: 0 = hard crop (no feather), 100 = full smooth feather
        var vigWidthFactor = state.vignetteWidth / 100;

        // Crop-edge feather: how far inward from each edge the fade reaches.
        // 100% on the slider extends the fade ~25% of the canvas dimension
        // inward from each edge, leaving the central ~50% untouched. The
        // smoothstep inside the loop softens that into a clean ramp.
        var applyEdgeFeatherX = (state.cropEdgeFeatherX || 0) > 0;
        var applyEdgeFeatherY = (state.cropEdgeFeatherY || 0) > 0;
        var edgeFeatherWidthX = ((state.cropEdgeFeatherX || 0) / 100) * (workCw * 0.25);
        var edgeFeatherWidthY = ((state.cropEdgeFeatherY || 0) / 100) * (workCh * 0.25);

        // Mode (match canvas): always compute from displayed pixels (excluding black/white) for Match button preview and for vignette when selected
        if (needsPixelWork) {
          var step = 8;
          var buckets = {};
          var maxCount = 0;
          var maxKey = "16,16,16";
          var blackThresh = 25;
          var whiteThresh = 230;
          for (var si = 0; si < d.length; si += 4 * step) {
            var ar = d[si], ag = d[si + 1], ab = d[si + 2], aa = d[si + 3];
            if (aa < 128) continue;
            if (state.inverted) { ar = 255 - ar; ag = 255 - ag; ab = 255 - ab; }
            ar += br; ag += br; ab += br;
            ar = factor * (ar - 128) + 128;
            ag = factor * (ag - 128) + 128;
            ab = factor * (ab - 128) + 128;
            var gray = 0.2989 * ar + 0.587 * ag + 0.114 * ab;
            ar = gray + sat * (ar - gray);
            ag = gray + sat * (ag - gray);
            ab = gray + sat * (ab - gray);
            var rr = Math.max(0, Math.min(255, ar));
            var gg = Math.max(0, Math.min(255, ag));
            var bb = Math.max(0, Math.min(255, ab));
            if (rr <= blackThresh && gg <= blackThresh && bb <= blackThresh) continue;
            if (rr >= whiteThresh && gg >= whiteThresh && bb >= whiteThresh) continue;
            var rq = (rr >> 3);
            var gq = (gg >> 3);
            var bq = (bb >> 3);
            var key = rq + "," + gq + "," + bq;
            buckets[key] = (buckets[key] || 0) + 1;
            if (buckets[key] > maxCount) { maxCount = buckets[key]; maxKey = key; }
          }
          var parts = maxKey.split(",");
          state._vignetteModeR = (parseInt(parts[0], 10) << 3) + 4;
          state._vignetteModeG = (parseInt(parts[1], 10) << 3) + 4;
          state._vignetteModeB = (parseInt(parts[2], 10) << 3) + 4;
          if (typeof updateMatchButtonColor === "function") updateMatchButtonColor();
        }

        for (var i = 0; i < d.length; i += 4) {
          var r = d[i], g = d[i + 1], b = d[i + 2];

          // Invert
          if (state.inverted) { r = 255 - r; g = 255 - g; b = 255 - b; }

          // Brightness
          r += br; g += br; b += br;

          // Contrast
          r = factor * (r - 128) + 128;
          g = factor * (g - 128) + 128;
          b = factor * (b - 128) + 128;

          // Saturation
          var gray = 0.2989 * r + 0.587 * g + 0.114 * b;
          r = gray + sat * (r - gray);
          g = gray + sat * (g - gray);
          b = gray + sat * (b - gray);

          // Hue rotation — applies AFTER saturation so a desaturated
          // pixel rotates around its (now-grey) luma axis and stays
          // grey, which matches the intuitive "spin the colour wheel"
          // mental model. Skips entirely when hue is zero.
          if (applyHue) {
            var hr = hrr * r + hrg * g + hrb * b;
            var hg = hgr * r + hgg * g + hgb * b;
            var hb = hbr * r + hbg * g + hbb * b;
            r = hr; g = hg; b = hb;
          }

          // Vignette — fade to transparent / black / white / color / mode outside radius.
          // Coords are in work-canvas space (matches cx/cy/maxR above).
          if (applyVignette) {
            var px = (i / 4) % workCw;
            var py = Math.floor((i / 4) / workCw);
            var dx = px - cx;
            var dy = py - cy;
            var dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > vigR) {
              var maxFade = maxR - vigR;
              var fadeLen = maxFade * vigWidthFactor;
              var t = fadeLen > 0.5 ? Math.min((dist - vigR) / fadeLen, 1.0) : 1.0;
              t = t * t * (3 - 2 * t);
              var fade = state.vignetteFade || "transparent";
              if (fade === "transparent") {
                d[i + 3] = d[i + 3] * (1 - t);
              } else if (fade === "black") {
                r = r * (1 - t);
                g = g * (1 - t);
                b = b * (1 - t);
              } else if (fade === "white") {
                r = r * (1 - t) + 255 * t;
                g = g * (1 - t) + 255 * t;
                b = b * (1 - t) + 255 * t;
              } else if (fade === "custom") {
                var hex = (state.vignetteFadeColor || "#000000").replace(/^#/, "");
                var fr = parseInt(hex.substr(0, 2), 16);
                var fg = parseInt(hex.substr(2, 2), 16);
                var fb = parseInt(hex.substr(4, 2), 16);
                r = r * (1 - t) + fr * t;
                g = g * (1 - t) + fg * t;
                b = b * (1 - t) + fb * t;
              } else if (fade === "mode") {
                var modeR = state._vignetteModeR !== undefined ? state._vignetteModeR : 0;
                var modeG = state._vignetteModeG !== undefined ? state._vignetteModeG : 0;
                var modeB = state._vignetteModeB !== undefined ? state._vignetteModeB : 0;
                r = r * (1 - t) + modeR * t;
                g = g * (1 - t) + modeG * t;
                b = b * (1 - t) + modeB * t;
              }
            }
          }

          // Crop-edge feather (X/Y) — fades the canvas toward the configured
          // vignetteFade colour as pixels approach the left/right or top/
          // bottom edges. The CSS-only mask approach (still wired up for
          // editor responsiveness) only affected display, so mockups and
          // exports rendered without the fade. Baking it into the pixel
          // data here means the snapshot used for product cards / preview
          // mockups carries the same effect end-to-end.
          if (applyEdgeFeatherX || applyEdgeFeatherY) {
            var epx = (i / 4) % workCw;
            var epy = Math.floor((i / 4) / workCw);
            var eTx = 0, eTy = 0;
            if (applyEdgeFeatherX) {
              var distEdgeX = Math.min(epx, (workCw - 1) - epx);
              if (distEdgeX < edgeFeatherWidthX) {
                var rawX = 1 - (distEdgeX / edgeFeatherWidthX);
                eTx = rawX * rawX * (3 - 2 * rawX);
              }
            }
            if (applyEdgeFeatherY) {
              var distEdgeY = Math.min(epy, (workCh - 1) - epy);
              if (distEdgeY < edgeFeatherWidthY) {
                var rawY = 1 - (distEdgeY / edgeFeatherWidthY);
                eTy = rawY * rawY * (3 - 2 * rawY);
              }
            }
            // Closer-to-any-edge wins so the fade reads as directional
            // when only one axis is enabled (proof of concept for the
            // user request: dialing X up should darken the left/right
            // edges to black without touching top/bottom).
            var eT = eTx > eTy ? eTx : eTy;
            if (eT > 0) {
              var eFade = state.vignetteFade || "transparent";
              if (eFade === "transparent") {
                d[i + 3] = d[i + 3] * (1 - eT);
              } else if (eFade === "black") {
                r = r * (1 - eT);
                g = g * (1 - eT);
                b = b * (1 - eT);
              } else if (eFade === "white") {
                r = r * (1 - eT) + 255 * eT;
                g = g * (1 - eT) + 255 * eT;
                b = b * (1 - eT) + 255 * eT;
              } else if (eFade === "custom") {
                var ehex = (state.vignetteFadeColor || "#000000").replace(/^#/, "");
                var efr = parseInt(ehex.substr(0, 2), 16);
                var efg = parseInt(ehex.substr(2, 2), 16);
                var efb = parseInt(ehex.substr(4, 2), 16);
                r = r * (1 - eT) + efr * eT;
                g = g * (1 - eT) + efg * eT;
                b = b * (1 - eT) + efb * eT;
              } else if (eFade === "mode") {
                var emR = state._vignetteModeR !== undefined ? state._vignetteModeR : 0;
                var emG = state._vignetteModeG !== undefined ? state._vignetteModeG : 0;
                var emB = state._vignetteModeB !== undefined ? state._vignetteModeB : 0;
                r = r * (1 - eT) + emR * eT;
                g = g * (1 - eT) + emG * eT;
                b = b * (1 - eT) + emB * eT;
              }
            }
          }

          d[i] = Math.max(0, Math.min(255, r));
          d[i + 1] = Math.max(0, Math.min(255, g));
          d[i + 2] = Math.max(0, Math.min(255, b));
        }

        workCtx.putImageData(imageData, 0, 0);
        if (useDownsampled) {
          // Blit the processed work canvas back onto the main canvas at full
          // resolution. drawImage's GPU scaling is ~1000× faster than the JS
          // pixel loop and the slight interpolation blur is invisible to the
          // user at slider-drag speeds. Export bypasses this branch entirely.
          ctx.drawImage(workCanvas, 0, 0, cw, ch);
        }
      }

      // ── Timestamp caption (Tools → Timestamp) ─────────────────
      // A small art-style caption stamped on the print area:
      // "21 April 2026 · 12:00 UTC · 171 Å". Sans-serif, lightly
      // shadowed for legibility on bright corona. Drawn after pixel
      // effects (vignette/feather) so it stays crisp.
      if (state.timestampStamp) {
        var tsText = _composeTimestampCaption();
        if (tsText) {
          ctx.save();
          // Font sized to the canvas (so the caption is the same fraction
          // of the image whether the canvas is 512px preview or 1536px
          // HQ).
          var tsRefH = Math.min(cw, ch);
          var tsScale = Math.max(50, Math.min(250, state.timestampScale || 100)) / 100;
          var tsSize = Math.max(8, Math.round(Math.max(11, tsRefH * 0.028) * tsScale));
          var tsInset = Math.max(8, Math.round(tsRefH * 0.025));
          ctx.font = "500 " + tsSize + "px 'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif";
          // Position resolves to one of six anchors (top|bottom × left|center|right).
          var tsPos = state.timestampPos || "bottom-right";
          var tsParts = tsPos.split("-");
          var tsV = tsParts[0] === "top" ? "top" : "bottom";
          var tsH = (tsParts[1] === "left" || tsParts[1] === "center") ? tsParts[1] : "right";
          var tsX, tsY;
          if (tsH === "left")        { ctx.textAlign = "left";   tsX = tsInset; }
          else if (tsH === "center") { ctx.textAlign = "center"; tsX = cw / 2; }
          else                       { ctx.textAlign = "right";  tsX = cw - tsInset; }
          // Vertical offset is a 0..100 slider mapped to up-to-30% of the
          // shorter canvas dimension, applied INWARD from the chosen
          // vertical anchor. Lets users nudge the caption away from a
          // corona / mockup bezel that clips it.
          var tsOffsetPx = ((state.timestampVOffset || 0) / 100) * (tsRefH * 0.30);
          if (tsV === "top")         { ctx.textBaseline = "top";        tsY = tsInset + tsOffsetPx; }
          else                       { ctx.textBaseline = "alphabetic"; tsY = ch - tsInset - tsOffsetPx; }
          // Soft shadow so the caption reads on either a bright disk or
          // a dark vignette without needing a heavy stroke.
          ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
          ctx.shadowBlur = Math.max(2, Math.round(tsSize * 0.2));
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 1;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = /^#[0-9a-f]{6}$/i.test(state.timestampColor || "") ? state.timestampColor : "#ffffff";
          ctx.fillText(tsText, tsX, tsY);
          ctx.restore();
        }
      }

      // ── Text overlay (live preview, not burned in) ────────────
      if (state.textOverlay && state.textOverlay.text) {
        var tov = state.textOverlay;
        // Resolve normalised position/size into pixel coords for THIS
        // canvas. The text used to store absolute pixel x/y/size which
        // drifted when the canvas resized (HQ swap, mockup snapshot,
        // export) — text placed centred on a 512px canvas ended up in
        // the upper-left of a 1536px snapshot. Normalised storage means
        // "centre" stays centre regardless of resolution.
        _resolveTextPx(tov, cw, ch);
        ctx.save();
        ctx.font = "bold " + tov._pixelSize + "px '" + tov.font + "', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        // Shadow effect
        if (tov.shadow && tov.shadow.enabled) {
          ctx.shadowColor = tov.shadow.color;
          ctx.shadowBlur = tov.shadow.blur;
          ctx.shadowOffsetX = tov.shadow.offsetX;
          ctx.shadowOffsetY = tov.shadow.offsetY;
        }

        if (tov.arc && tov.arc.enabled) {
          // ── Arc/Curved text ──
          drawArcText(ctx, tov);
        } else {
          // ── Straight text ──
          if (tov.strokeWidth > 0) {
            ctx.strokeStyle = tov.strokeColor;
            ctx.lineWidth = tov.strokeWidth * 2;
            ctx.lineJoin = "round";
            ctx.strokeText(tov.text, tov._pixelX, tov._pixelY);
          }
          if (!tov.outlined) {
            ctx.fillStyle = tov.color;
            ctx.fillText(tov.text, tov._pixelX, tov._pixelY);
          }
        }
        ctx.restore();
      }

      // ── Clock numbers (wall_clock only; 12 at top, 1–11 clockwise) ──
      // Skipped when burning: the clean snapshot that feeds drawProductMockup
      // must be numeral-free, or the mockup's own numeral pass doubles them
      // (2026-07-25, Conner's clock report). drawProductMockup is the single
      // source of truth for numerals on every displayed/exported surface.
      if (!state._burningCanvas && state.clockNumbers && _isWallClock(state.selectedProduct)) {
        var cn = state.clockNumbers;
        var cw = solarCanvas.width;
        var ch = solarCanvas.height;
        var cx = cw / 2;
        var cy = ch / 2;
        var half = Math.min(cw, ch) / 2;
        var r = (cn.radiusPct != null ? cn.radiusPct : 80) / 100 * half;
        // Font size + stroke width are scaled by half / CLOCK_REF_HALF so the
        // numerals are always the same fraction of the clock face regardless
        // of whether the canvas is 512 (preview) or 1536 (HQ active) or 65
        // (mockup). Without this, after the HQ canvas-resolution bump the
        // user's "size = 50" became invisible in the editor and the mockup
        // path used a different multiplier — the two panes drifted out of
        // sync. CLOCK_REF_HALF=256 matches the original 512-px canvas so
        // existing slider values look the same as before.
        var CLOCK_REF_HALF = 256;
        var sizeUnit = cn.size != null ? cn.size : 50;
        var sizePx = sizeUnit * (half / CLOCK_REF_HALF);
        var strokePx = (cn.strokeWidth || 0) * 2 * (half / CLOCK_REF_HALF);
        ctx.save();
        ctx.font = "bold " + sizePx + "px '" + (cn.font || "Inter") + "', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (var h = 1; h <= 12; h++) {
          // Standard clock layout: 12 at top, increasing clockwise.
          // angle measured from 12-o'clock, clockwise → use sin for x, -cos for y.
          var angle = h * (Math.PI * 2 / 12);
          var x = cx + r * Math.sin(angle);
          var y = cy - r * Math.cos(angle);
          var numLabel = (cn.style === "roman") ? ROMAN_NUMERALS[h] : String(h);
          if (strokePx > 0) {
            ctx.strokeStyle = cn.strokeColor || "#000";
            ctx.lineWidth = strokePx;
            ctx.lineJoin = "round";
            ctx.strokeText(numLabel, x, y);
          }
          ctx.fillStyle = cn.color || "#fff";
          ctx.fillText(numLabel, x, y);
        }
        ctx.restore();
      }

      if (typeof applyCropEdgeMask === "function") applyCropEdgeMask();

      // Circular clip for round products (wall_clock)
      if (isCircularProduct) {
        var circR = Math.min(cw, ch) / 2;
        var tmpCirc = document.createElement("canvas");
        tmpCirc.width = cw;
        tmpCirc.height = ch;
        var tmpCtx = tmpCirc.getContext("2d");
        tmpCtx.beginPath();
        tmpCtx.arc(cw / 2, ch / 2, circR, 0, Math.PI * 2);
        tmpCtx.clip();
        tmpCtx.drawImage(solarCanvas, 0, 0);
        ctx.clearRect(0, 0, cw, ch);
        ctx.drawImage(tmpCirc, 0, 0);
      }

      // ── Background-colour fill for transparent areas ─────────────────────────────────
      // Fills any pixel whose alpha is < 10 with the chosen background colour.
      // This covers:
      //   • pan-off areas on square/rectangular crops (image doesn't reach the edge)
      //   • corner pixels outside the circular clip (wall_clock)
      // Must run AFTER the pixel loop (so mode colour is known) and AFTER the circular clip.
      var _bgFadePost = state.vignetteFade || "black";
      if (_bgFadePost !== "transparent") {
        var _bgR = 0, _bgG = 0, _bgB = 0;
        if (_bgFadePost === "white") { _bgR = 255; _bgG = 255; _bgB = 255; }
        else if (_bgFadePost === "custom") {
          var _bgHex = (state.vignetteFadeColor || "#000000").replace(/^#/, "");
          _bgR = parseInt(_bgHex.substr(0, 2), 16);
          _bgG = parseInt(_bgHex.substr(2, 2), 16);
          _bgB = parseInt(_bgHex.substr(4, 2), 16);
        } else if (_bgFadePost === "mode") {
          _bgR = state._vignetteModeR || 0;
          _bgG = state._vignetteModeG || 0;
          _bgB = state._vignetteModeB || 0;
        }
        // "black" stays 0,0,0 — already initialised above
        var bgPostData = ctx.getImageData(0, 0, cw, ch);
        var bgpd = bgPostData.data;
        var bgChanged = false;
        for (var bpi = 0; bpi < bgpd.length; bpi += 4) {
          if (bgpd[bpi + 3] < 10) {
            bgpd[bpi]     = _bgR;
            bgpd[bpi + 1] = _bgG;
            bgpd[bpi + 2] = _bgB;
            bgpd[bpi + 3] = 255;
            bgChanged = true;
          }
        }
        if (bgChanged) ctx.putImageData(bgPostData, 0, 0);
      }

      // Fixed frame border & guide lines — skipped when burning so they aren't baked in
      if (!state._burningCanvas) {
        // ── Orange frame border ──────────────────────────────────
        if (state.showOverlay !== false) {
          ctx.save();
          ctx.strokeStyle = "rgba(255, 152, 0, 0.95)";
          ctx.lineWidth = Math.max(4, Math.min(12, solarCanvas.width / 128));
          ctx.setLineDash([]);
          if (isCircularProduct) {
            var borderR = Math.min(cw, ch) / 2 - ctx.lineWidth / 2;
            ctx.beginPath();
            ctx.arc(cw / 2, ch / 2, borderR, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            ctx.strokeRect(0, 0, solarCanvas.width, solarCanvas.height);
          }
          ctx.restore();
        }

        // ── Guide lines (spine / centre cross) ───────────────────
        if (state.showGuides) {
          ctx.save();
          ctx.strokeStyle = "rgba(0, 210, 255, 0.80)";
          ctx.lineWidth = Math.max(1, Math.round(cw / 400));
          ctx.setLineDash([Math.round(cw / 40), Math.round(cw / 80)]);
          // Vertical centre line (spine for journals; centre for all)
          ctx.beginPath();
          ctx.moveTo(cw / 2, 0);
          ctx.lineTo(cw / 2, ch);
          ctx.stroke();
          // Horizontal centre line
          ctx.beginPath();
          ctx.moveTo(0, ch / 2);
          ctx.lineTo(cw, ch / 2);
          ctx.stroke();
          // Thirds (light, dashed)
          ctx.strokeStyle = "rgba(0, 210, 255, 0.35)";
          [cw / 3, (2 * cw) / 3].forEach(function(x) {
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, ch); ctx.stroke();
          });
          [ch / 3, (2 * ch) / 3].forEach(function(y) {
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke();
          });
          ctx.restore();
        }
      }

      // Live-update the selected product preview — redraws persistent canvas,
      // no DOM mutations. Skipped while burning: the burning render exists only
      // to produce the clean snapshot INSIDE drawProductMockup, so re-entering
      // refreshLivePreview → drawProductMockup here would recurse.
      if (!state._burningCanvas) refreshLivePreview();
    }

    // ── Edit tools ───────────────────────────────────────────────
    document.querySelector(".edit-toolbar").addEventListener("click", function(e) {
      var btn = e.target.closest(".edit-btn");
      if (!btn) return;
      var tool = btn.dataset.tool;

      if (tool === "rotate") {
        state.rotation = (state.rotation + 90) % 360;
        renderCanvas();
      } else if (tool === "flipH") {
        state.flipH = !state.flipH;
        renderCanvas();
      } else if (tool === "flipV") {
        state.flipV = !state.flipV;
        renderCanvas();
      } else if (tool === "flipAspect") {
        var faProductId = state.selectedProduct;
        if (faProductId) {
          state.aspectFlippedByProduct[faProductId] = !state.aspectFlippedByProduct[faProductId];
          var faProduct = PRODUCTS.find(function(p) { return p.id === faProductId; });
          var faAR = getEffectiveAspectRatio(faProduct);
          if (faAR && faAR.w && faAR.h) {
            state.cropRatio = faAR.w + ":" + faAR.h;
            syncCropRatioUI();
          }
          renderCanvas();
          if (typeof _checkTextOverflow === "function") _checkTextOverflow();
        }
      } else if (tool === "invert") {
        state.inverted = !state.inverted;
        btn.classList.toggle("active", state.inverted);
        renderCanvas();
      } else if (tool === "reset") {
        state.rotation = 0;
        state.flipH = false;
        state.flipV = false;
        state.inverted = false;
        state.brightness = 0;
        state.contrast = 0;
        state.saturation = 100;
        state.hue = 0;
        // Vignette OFF on reset (was 24 = moderate dark vignette).
        // Many users were thrown by a "fresh" image showing edge
        // darkening; the cleaner default is no vignette and let them
        // dial it in if they want one.
        state.vignette = 0;
        state.vignetteWidth = 0;
        state.vignetteFade = "black";
        state.vignetteFadeColor = "#000000";
        state.cropEdgeFeatherX = 0;
        state.cropEdgeFeatherY = 0;
        state.textOverlay = null;
        state.textMode = false;
        if (state.selectedProduct) state.aspectFlippedByProduct[state.selectedProduct] = false;
        state.clockNumbers = null;
        // Re-sync the Hide/Show-numerals label. Without this the button still
        // read "Hide numerals" after a Reset had already removed them, so the
        // next tap re-ran the hide branch and appeared to do nothing — the user
        // had to tap twice to get numerals back. (Conner's clock session,
        // 2026-07-26: he lost his numerals to Reset.)
        if (typeof _syncClockToggleLabel === "function") _syncClockToggleLabel();
        if (typeof syncVignetteFadeUI === "function") syncVignetteFadeUI();
        $("#brightnessSlider").value = 0;
        $("#contrastSlider").value = 0;
        $("#saturationSlider").value = 100;
        if ($("#hueSlider")) { $("#hueSlider").value = 0; $("#hueVal").textContent = "0°"; }
        $("#vignetteSlider").value = 100;  // slider is inverted: 100 = no vignette
        $("#vigWidthSlider").value = 0;
        if ($("#cropEdgeXSlider")) { $("#cropEdgeXSlider").value = 0; $("#cropEdgeXVal").textContent = "0"; }
        if ($("#cropEdgeYSlider")) { $("#cropEdgeYSlider").value = 0; $("#cropEdgeYVal").textContent = "0"; }
        $("#brightnessVal").textContent = "0";
        $("#contrastVal").textContent = "0";
        $("#saturationVal").textContent = "100";
        $("#vignetteVal").textContent = "0";
        $("#vigWidthVal").textContent = "0";
        if (typeof applyCropEdgeMask === "function") applyCropEdgeMask();
        if ($("#cropSlider")) { $("#cropSlider").value = 100; $("#cropVal").textContent = "100%"; }
        state.cropZoom = 100;
        var ref = state.originalImage;
        if (ref) {
          var rw = state.rotation % 180 !== 0 ? ref.naturalHeight : ref.naturalWidth;
          var rh = state.rotation % 180 !== 0 ? ref.naturalWidth : ref.naturalHeight;
          state.panX = rw / 2;
          state.panY = rh / 2;
        } else {
          state.panX = 0;
          state.panY = 0;
        }
        applyCanvasView();
        document.querySelector('[data-tool="invert"]').classList.remove("active");
        document.querySelector('[data-tool="pan"]').classList.remove("active");
        document.querySelector('[data-tool="text"]').classList.remove("active");
        var clockBtn = document.querySelector('[data-tool="clockNumbers"]');
        if (clockBtn) clockBtn.classList.remove("active");
        $("#textToolPanel").classList.add("hidden");
        var clockPanel = document.getElementById("clockNumbersPanel");
        if (clockPanel) clockPanel.classList.add("hidden");
        exitCropMode();
        renderCanvas();
      } else if (tool === "pan") {
        var cropBtn = document.querySelector('[data-tool="crop"]');
        if (cropBtn) cropBtn.classList.remove("active");
        if (adjustmentsPanelEl) { adjustmentsPanelEl.classList.add("hidden"); }
        if (adjustmentsBtnEl) adjustmentsBtnEl.classList.remove("active");
        exitCropMode();
        btn.classList.add("active");
        solarCanvas.style.cursor = "grab";
      } else if (tool === "text") {
        if (adjustmentsPanelEl) { adjustmentsPanelEl.classList.add("hidden"); }
        if (adjustmentsBtnEl) adjustmentsBtnEl.classList.remove("active");
        enterTextMode();
      } else if (tool === "clockNumbers") {
        if (adjustmentsPanelEl) { adjustmentsPanelEl.classList.add("hidden"); }
        if (adjustmentsBtnEl) adjustmentsBtnEl.classList.remove("active");
        var cnPanel = document.getElementById("clockNumbersPanel");
        if (cnPanel) {
          var opening = cnPanel.classList.contains("hidden");
          cnPanel.classList.toggle("hidden");
          btn.classList.toggle("active", opening);
          if (opening) {
            applyClockNumbersFromPanel(); // live preview as soon as panel opens
          } else {
            state.clockNumbers = null;   // hide numbers when panel closes
            renderCanvas();
          }
        }
      }
    });

    // ── Tab toggle (Geometry / Adjust / Clock / Tools) ─────────────
    // Collapsable: clicking the active tab again hides every panel and
    // reveals the friendly hint, so first-time users see a calm editor
    // rather than a wall of controls. Clicking a different tab swaps.
    var adjustmentsBtnEl = null;   // no longer a standalone button
    var adjustmentsPanelEl = null;
    (function() {
      var tabs = document.querySelectorAll(".edit-tab");
      var hint = document.getElementById("editTabHint");
      function _collapseAll() {
        tabs.forEach(function(t) {
          t.classList.remove("active");
          t.setAttribute("aria-selected", "false");
          t.setAttribute("tabindex", "-1");
        });
        document.querySelectorAll(".edit-tab-panel").forEach(function(p) { p.classList.add("hidden"); });
        if (hint) hint.classList.remove("hidden");
        // After collapse, the FIRST visible tab is the roving-tabindex
        // anchor so keyboard users can re-enter the tablist with Tab.
        var firstVisible = Array.prototype.find.call(tabs, function(t) { return !t.classList.contains("hidden"); });
        if (firstVisible) firstVisible.setAttribute("tabindex", "0");
      }
      function _activate(tab) {
        tabs.forEach(function(t) {
          t.classList.remove("active");
          t.setAttribute("aria-selected", "false");
          t.setAttribute("tabindex", "-1");
        });
        document.querySelectorAll(".edit-tab-panel").forEach(function(p) { p.classList.add("hidden"); });
        tab.classList.add("active");
        tab.setAttribute("aria-selected", "true");
        tab.setAttribute("tabindex", "0");
        if (hint) hint.classList.add("hidden");
        var panel = document.getElementById("tabPanel_" + tab.dataset.tab);
        if (panel) panel.classList.remove("hidden");
        // Activating the Clock tab on a wall_clock product seeds
        // state.clockNumbers from the panel's defaults so the 12 numerals
        // appear in both the editor canvas AND the mock mockups
        // immediately — without this the user had to wiggle a slider
        // before any numerals showed up at all.
        if (tab.dataset.tab === "clock"
            && _isWallClock(state.selectedProduct)
            && !state.clockNumbers
            && typeof applyClockNumbersFromPanel === "function") {
          applyClockNumbersFromPanel();
          if (typeof refreshLivePreview === "function") refreshLivePreview();
          if (typeof scheduleMockupRefresh === "function") scheduleMockupRefresh();
        }
      }
      // Initial roving tabindex: first visible tab is the entry point.
      var firstVisible = Array.prototype.find.call(tabs, function(t) { return !t.classList.contains("hidden"); });
      if (firstVisible) firstVisible.setAttribute("tabindex", "0");

      tabs.forEach(function(tab) {
        tab.addEventListener("click", function() {
          var alreadyActive = tab.classList.contains("active");
          if (alreadyActive) {
            // Toggle off — show the hint, no panel expanded.
            _collapseAll();
            return;
          }
          _activate(tab);
        });
        // Keyboard navigation per ARIA Authoring Practices for tabs:
        //   ← / ↑ : previous visible tab (wraps)
        //   → / ↓ : next visible tab (wraps)
        //   Home  : first visible
        //   End   : last visible
        //   Space / Enter : activate (default browser behaviour on a
        //                   <button>, no extra handling needed)
        tab.addEventListener("keydown", function(e) {
          var key = e.key;
          if (key !== "ArrowLeft" && key !== "ArrowRight"
              && key !== "ArrowUp" && key !== "ArrowDown"
              && key !== "Home" && key !== "End") return;
          e.preventDefault();
          var visible = Array.prototype.filter.call(tabs, function(t) { return !t.classList.contains("hidden"); });
          if (!visible.length) return;
          var idx = visible.indexOf(tab);
          if (idx < 0) idx = 0;
          var nextIdx = idx;
          if (key === "ArrowLeft" || key === "ArrowUp") nextIdx = (idx - 1 + visible.length) % visible.length;
          else if (key === "ArrowRight" || key === "ArrowDown") nextIdx = (idx + 1) % visible.length;
          else if (key === "Home") nextIdx = 0;
          else if (key === "End") nextIdx = visible.length - 1;
          var next = visible[nextIdx];
          if (!next) return;
          _activate(next);
          next.focus();
        });
      });
    }());

    // ── Lightweight mockup refresh ───────────────────────────────
    // Problem: every slider `input` event used to call renderProducts(),
    // which tears down and rebuilds the entire product grid DOM (~26 cards,
    // each with a canvas redraw + event-handler re-binding). During a drag
    // that fires up to 60×/s, the main thread was spending all its time
    // rebuilding cards that were mostly offscreen anyway — sliders felt
    // completely unresponsive.
    //
    // Fix: two-layer optimization.
    //   1. scheduleMockupRefresh() coalesces bursts of input events into
    //      one update per animation frame via requestAnimationFrame.
    //   2. On that frame, only cards currently intersecting the viewport
    //      (tracked by IntersectionObserver) have their existing canvas
    //      re-drawn — no DOM teardown, no offscreen work.
    //
    // The heavyweight renderProducts() is still used when the set of cards
    // or their DOM shape actually changes (new Printify mockups arrive,
    // variants load, session catalog updates, etc.).
    var _visibleCards = (typeof WeakSet === "function") ? new WeakSet() : null;
    var _cardObserver = null;
    if (typeof IntersectionObserver === "function") {
      _cardObserver = new IntersectionObserver(function(entries) {
        entries.forEach(function(entry) {
          if (!_visibleCards) return;
          if (entry.isIntersecting) _visibleCards.add(entry.target);
          else _visibleCards.delete(entry.target);
        });
      }, { rootMargin: "200px 0px", threshold: 0 });
    }
    function observeProductCards() {
      if (!_cardObserver) return;
      // Do NOT pre-populate _visibleCards — the observer will emit an initial
      // callback (async, within a frame) marking the cards that actually
      // intersect the viewport. Pre-adding all cards defeats the whole point
      // of offscreen-skipping: the first rAF after slider drag would refresh
      // every mockup, re-introducing the lag for users scrolled near the top.
      var cards = productGrid ? productGrid.querySelectorAll(".product-card") : [];
      cards.forEach(function(c) { _cardObserver.observe(c); });
      var userReqGrid = document.getElementById("userRequestsGrid");
      if (userReqGrid) {
        userReqGrid.querySelectorAll(".product-card").forEach(function(c) {
          _cardObserver.observe(c);
        });
      }
    }
    function _isCardVisible(card) {
      // No observer support (ancient browser) → refresh everything.
      if (!_visibleCards || !_cardObserver) return true;
      return _visibleCards.has(card);
    }
    var _pendingRefresh = false;
    function scheduleMockupRefresh() {
      if (_pendingRefresh) return;
      _pendingRefresh = true;
      (window.requestAnimationFrame || function(cb) { return setTimeout(cb, 16); })(function() {
        _pendingRefresh = false;
        _refreshVisibleMockups();
      });
    }
    // renderCanvas is the single biggest cost per slider input (~8ms on a 2K
    // source image). During a drag the browser fires `input` events at up to
    // 60/s, so back-to-back synchronous renderCanvas calls block the main
    // thread and starve subsequent events. scheduleCanvasRender collapses
    // bursts into one paint per animation frame — the slider's DOM value
    // still updates immediately (so the numeric readout tracks the thumb),
    // but the canvas redraws at display refresh rate.
    var _pendingCanvasRender = false;
    function scheduleCanvasRender() {
      if (_pendingCanvasRender) return;
      _pendingCanvasRender = true;
      (window.requestAnimationFrame || function(cb) { return setTimeout(cb, 16); })(function() {
        _pendingCanvasRender = false;
        renderCanvas();
      });
    }
    function _refreshVisibleMockups() {
      if (!productGrid || !state.originalImage || !solarCanvas || solarCanvas.width === 0) return;
      var allCards = productGrid.querySelectorAll(".product-card");
      var userReqGrid = document.getElementById("userRequestsGrid");
      if (userReqGrid) {
        allCards = Array.prototype.concat.call(
          Array.prototype.slice.call(allCards),
          Array.prototype.slice.call(userReqGrid.querySelectorAll(".product-card"))
        );
      }
      for (var i = 0; i < allCards.length; i++) {
        var card = allCards[i];
        if (!_isCardVisible(card)) continue;
        var pid = card.dataset.productId;
        var product = PRODUCTS.find(function(p) { return p.id === pid; });
        if (!product) continue;
        // A card shows either a Printify-hosted <img> (already final) or a
        // canvas we own. Only the canvas path needs live updates from edits.
        var preview = card.querySelector(".product-preview");
        if (!preview) continue;
        var canvas = preview.querySelector("canvas");
        if (!canvas) continue;
        var mctx = canvas.getContext("2d");
        var variant = (typeof getSelectedVariantForProduct === "function")
          ? getSelectedVariantForProduct(pid) : null;
        mctx.clearRect(0, 0, canvas.width, canvas.height);
        drawProductMockup(mctx, pid, solarCanvas.width, solarCanvas.height, variant);
      }
    }

    // ── Sliders ──────────────────────────────────────────────────
    // scheduleMockupRefresh is rAF-coalesced + offscreen-skipping, so it's
    // cheap enough to call from every slider — users now see brightness/
    // contrast/saturation changes reflected in visible product mockups too.
    function setupSlider(sliderId, valId, stateKey) {
      var slider = $("#" + sliderId);
      var valEl = $("#" + valId);
      slider.addEventListener("input", function() {
        state[stateKey] = parseInt(slider.value, 10);
        valEl.textContent = slider.value;
        scheduleCanvasRender();
        scheduleMockupRefresh();
      });
    }

    setupSlider("brightnessSlider", "brightnessVal", "brightness");
    setupSlider("contrastSlider", "contrastVal", "contrast");
    // Hue: shares the same setup, but the readout needs a "°" suffix
    // (otherwise it reads as a raw integer next to the other 0-200
    // scales). Wired inline rather than extending setupSlider with
    // a format-string param for a one-off.
    var _hueSliderEl = $("#hueSlider");
    var _hueValEl = $("#hueVal");
    if (_hueSliderEl && _hueValEl) {
      _hueSliderEl.addEventListener("input", function() {
        state.hue = parseInt(_hueSliderEl.value, 10) || 0;
        _hueValEl.textContent = state.hue + "°";
        scheduleCanvasRender();
        scheduleMockupRefresh();
      });
    }
    setupSlider("saturationSlider", "saturationVal", "saturation");
    // Vignette slider is inverted: slider 0 = max vignette (100), slider 100 = no vignette (0)
    var vignetteSliderEl = $("#vignetteSlider");
    var vignetteValEl = $("#vignetteVal");
    if (vignetteSliderEl) {
      vignetteSliderEl.addEventListener("input", function() {
        state.vignette = 100 - parseInt(vignetteSliderEl.value, 10);
        vignetteValEl.textContent = state.vignette;
        scheduleCanvasRender();
        scheduleMockupRefresh();
      });
    }
    setupSlider("vigWidthSlider", "vigWidthVal", "vignetteWidth");

    // ── Double-click any slider → reset it to its default ──────
    // Every editor slider sets its HTML `value=` attribute to the
    // intended default (brightness=0, crop=100, vignette=76 i.e.
    // state.vignette=24 after inversion, hue=0, etc.). On dblclick we
    // read the input's defaultValue (which reflects that HTML default
    // even if the user has dragged it), assign it back, and dispatch
    // an `input` event so every existing slider handler — including
    // the inverted-mapping wrappers like vignetteSlider — runs through
    // its normal wiring (state update + scheduleCanvasRender +
    // scheduleMockupRefresh). One delegated handler covers every
    // range input in the document, including ones added later by
    // dynamic panels (clock numbers, text tool, etc.).
    document.addEventListener("dblclick", function(e) {
      var el = e.target;
      if (!(el && el.tagName === "INPUT" && el.type === "range")) return;
      // Respect explicit opt-out (so a slider that wants a custom
      // default can carry data-no-dblclick-reset and skip this).
      if (el.dataset && el.dataset.noDblclickReset != null) return;
      var def = el.defaultValue;
      if (def == null || def === "") return;
      if (el.value === def) return; // nothing to do
      el.value = def;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      // Some sliders also key off "change" rather than "input" (rare,
      // but cheap insurance).
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // ── Slider step buttons (Cole Ramirez round-2 motor/AT, P0) ──────
    // Every continuous range input gets a visible −/+ button pair. The
    // win: macOS/iOS Voice Control users can say "Click decrease
    // vignette" instead of "Press left arrow" 40×, and Switch Control
    // users get a discrete, scannable target per direction. The buttons
    // dispatch the SAME synthetic input+change events the dblclick-reset
    // handler above uses, so every existing slider handler — including
    // the inverted vignette mapping and the hue-degree readout — runs
    // unchanged, with no per-slider wiring. A discrete tap/click/Enter/
    // voice-activation moves one native `step`; press-and-hold
    // auto-repeats for pointer + switch users. Buttons stay in the tab
    // order so Switch Control scans them; keyboard users who prefer the
    // arrow keys can still ignore them (the slider thumb is the next
    // stop). Opt out per-input with data-no-step-buttons.
    function _sliderLabelText(slider) {
      var row = slider.closest(".slider-row, .field-row, .timestamp-pos-offset");
      if (row) {
        var lbl = row.querySelector("label, .field-label-sm");
        if (lbl && lbl.textContent.trim()) return lbl.textContent.trim().replace(/:$/, "");
      }
      return slider.getAttribute("aria-label") || slider.getAttribute("title") || "value";
    }
    function _stepSlider(slider, dir) {
      var step = parseFloat(slider.step) || 1;
      var min = slider.min !== "" ? parseFloat(slider.min) : -Infinity;
      var max = slider.max !== "" ? parseFloat(slider.max) : Infinity;
      var cur = parseFloat(slider.value);
      if (isNaN(cur)) cur = 0;
      var next = Math.min(max, Math.max(min, cur + dir * step));
      // Guard against float drift accumulating off-grid values.
      next = Math.round(next * 1e6) / 1e6;
      if (next === cur) return;
      slider.value = next;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function _makeStepBtn(slider, dir, labelText) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slider-step-btn";
      btn.setAttribute("aria-label", (dir < 0 ? "Decrease " : "Increase ") + labelText);
      // aria-hidden glyph: the accessible name comes from aria-label, so
      // AT doesn't read "minus" / "plus" on top of "Decrease vignette".
      btn.innerHTML = '<span aria-hidden="true">' + (dir < 0 ? "−" : "+") + "</span>";
      var holdTimer = null, repeatTimer = null, didRepeat = false;
      function endHold() {
        if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
        if (repeatTimer) { clearInterval(repeatTimer); repeatTimer = null; }
      }
      btn.addEventListener("pointerdown", function (e) {
        if (e.button != null && e.button !== 0) return; // primary / touch only
        didRepeat = false;
        holdTimer = setTimeout(function () {
          didRepeat = true;
          repeatTimer = setInterval(function () { _stepSlider(slider, dir); }, 60);
        }, 350);
      });
      btn.addEventListener("pointerup", endHold);
      btn.addEventListener("pointerleave", endHold);
      btn.addEventListener("pointercancel", endHold);
      btn.addEventListener("click", function () {
        // A press-and-hold that already auto-repeated fires a trailing
        // click; suppress it so the count isn't off by one. A plain
        // tap / keyboard Enter / Voice Control activation lands here
        // with didRepeat=false and does exactly one step.
        if (didRepeat) { didRepeat = false; return; }
        _stepSlider(slider, dir);
      });
      return btn;
    }
    function decorateSlidersWithStepButtons(root) {
      var sliders = (root || document).querySelectorAll('input[type="range"]');
      Array.prototype.forEach.call(sliders, function (slider) {
        if (slider.dataset.stepDecorated) return;
        if (slider.dataset.noStepButtons != null) return;
        slider.dataset.stepDecorated = "1";
        var labelText = _sliderLabelText(slider);
        // Launch review #7a: the row <label> elements have no `for`, so
        // the ranges had no accessible name. Reuse the row label.
        if (labelText && labelText !== "value" && !slider.hasAttribute("aria-label") && !slider.hasAttribute("aria-labelledby")) {
          slider.setAttribute("aria-label", labelText);
        }
        var minus = _makeStepBtn(slider, -1, labelText);
        var plus = _makeStepBtn(slider, +1, labelText);
        slider.parentNode.insertBefore(minus, slider);
        if (slider.nextSibling) slider.parentNode.insertBefore(plus, slider.nextSibling);
        else slider.parentNode.appendChild(plus);
      });
      // Same accessible-name fix for the selects and color pickers that
      // share those rows (they don't get step buttons).
      var fields = (root || document).querySelectorAll(
        '.slider-row select, .field-row select, .slider-row input[type="color"], .field-row input[type="color"]');
      Array.prototype.forEach.call(fields, function (field) {
        if (field.hasAttribute("aria-label") || field.hasAttribute("aria-labelledby")) return;
        var name = _sliderLabelText(field);
        if (name && name !== "value") field.setAttribute("aria-label", name);
      });
    }
    decorateSlidersWithStepButtons(document);

    // ── Crop & Vignette presets ───────────────────────────────────
    // Split into two independent axes so users can mix crop tightness with
    // vignette treatment freely, rather than picking from five combined
    // presets. Each axis sets only its own state fields and re-syncs the
    // corresponding slider DOM — the other axis is left untouched.
    // Compute the cropZoom % that fits the entire source image inside the
    // current product frame with no clipping (letterbox on the mismatched
    // axis). At zoom=100, the reference image fills the canvas on one axis
    // and gets clipped on the other; we want the *smaller* of the two fit
    // ratios so both axes fit. For a square source on a square product this
    // equals 100 (same as "fill"). For a 2:1 mug with square source it's
    // ~50. For extreme aspects it can go below the slider's old 50 floor,
    // which is why the slider min was dropped to 25.
    function computeFullCropZoom() {
      if (!state.originalImage) return 100;
      var ref = state.originalImage;
      var refW = ref.naturalWidth || 1;
      var refH = ref.naturalHeight || 1;
      var rotated = (state.rotation % 180 !== 0);
      var refCW = rotated ? refH : refW;
      var refCH = rotated ? refW : refH;
      var product = state.selectedProduct
        ? PRODUCTS.find(function(p) { return p.id === state.selectedProduct; })
        : null;
      var ar = getEffectiveAspectRatio(product);
      var cw = refCW, ch = refCH;
      if (product && ar && ar.w && ar.h) {
        var R = ar.w / ar.h;
        if (R >= refCW / refCH) {
          cw = refCW;
          ch = Math.max(1, Math.floor(refCW / R));
        } else {
          ch = refCH;
          cw = Math.max(1, Math.floor(refCH * R));
        }
      }
      var fit = Math.min(cw / refCW, ch / refCH);
      return Math.max(25, Math.min(300, Math.round(fit * 100)));
    }
    var CROP_MODES = {
      // cropZoom % of image inside the frame. Lower = more padding, higher =
      // tighter. `full` is a function because it depends on the currently
      // selected product's aspect ratio relative to the source image.
      full: computeFullCropZoom, // fits entire image inside print area
      fit:  71,                  // full solar disk with breathing room
      fill: 100,                 // frame edge-to-edge
    };
    // Vignette is split into two presets so each axis is independently
    // selectable: EDGE controls feather softness (vignetteWidth), RADIUS
    // controls how much of the image is inside the clear region (vignette
    // intensity, where 0 = no vignette and higher = tighter circle).
    var VIGNETTE_EDGE_MODES = {
      sharp: 0,   // crisp circle
      soft:  22,  // feathered fade
    };
    // The "disk" and "fit" presets are aspect-aware functions —
    // a constant slider value gives different physical radii on
    // a square vs. portrait canvas, so the preset has to invert
    // the renderer's geometry per current product.
    //   disk → vignette circle = 1 solar radius (R☉, 960" of sky)
    //   fit  → vignette circle = largest inscribed circle that
    //          touches the print rectangle's edge midpoints
    //          (radius = min(W,H)/2)
    var VIGNETTE_RADIUS_MODES = {
      off:  0,    // no vignette
      full: 12,   // gentle fade — vignette only catches the corners
      fit:  computeFitVignette,   // inscribed circle, edge-midpoints
      disk: computeDiskVignette,  // 1 R☉
    };
    // Both "fit" and "disk" are aspect- AND shape-aware: the
    // renderer uses a different maxR for round print areas
    // (inscribed-circle radius) vs. rectangular ones (half the
    // diagonal), so the same physical vignette size needs a
    // different slider value depending on whether the current
    // product's print boundary is a circle.
    function _isCircularSelectedProduct() {
      var p = (typeof PRODUCTS !== "undefined" && state.selectedProduct)
        ? PRODUCTS.find(function(x) { return x.id === state.selectedProduct; })
        : null;
      return (state.selectedProduct === "wall_clock") ||
             (p && p.printShape === "circle");
    }
    // Solve vigR = maxR · (1 − v/100 · 0.9) for the slider value that
    // gives the largest inscribed circle in the print rectangle:
    //   vigR  = min(W, H) / 2                  (inscribed circle radius)
    //   maxR  = ½ · √(W² + H²)                  (renderer's reference)
    //   v     = (1 − min(W,H) / √(W²+H²)) · 100 / 0.9
    // On a 1:1 product this is ~33; on a circular product the print
    // boundary already IS the inscribed circle so the answer is 0.
    function computeFitVignette() {
      if (_isCircularSelectedProduct()) return 0;
      var product = PRODUCTS.find(function(p) { return p.id === state.selectedProduct; });
      var ar = (product && typeof getEffectiveAspectRatio === "function")
        ? getEffectiveAspectRatio(product)
        : null;
      var W = ar ? ar.w : 1;
      var H = ar ? ar.h : 1;
      var minDim = Math.min(W, H);
      var diag = Math.sqrt(W * W + H * H);
      var ratio = minDim / diag;
      var v = (1 - ratio) * 100 / 0.9;
      return Math.max(0, Math.min(100, Math.round(v)));
    }
    // Solve the renderer's vignette geometry for the slider value that
    // produces a vignette radius equal to one solar radius:
    //   - Renderer: vigR = maxR · (1 − v/100 · 0.9)
    //     where maxR = ½·√(W² + H²) (half the canvas diagonal)
    //   - Astronomy: 1 R☉ = 960" of sky; FITS sampling is 0.6"/px on a
    //     4096-px frame, so disk radius in image-px = 1600. The image
    //     is drawn at scale max(W,H)/4096, so on the canvas the disk
    //     radius = 0.3906 · max(W, H).
    //   - The JPG branch in renderCanvas() scales JPG by 3000/(4096·0.6)
    //     so JPG and FITS land the disk at the same canvas size — the
    //     formula below covers both.
    // Setting vigR = disk-radius and solving for v:
    //   v = (1 − 0.78125 · max(W,H) / √(W² + H²)) · 100 / 0.9
    function computeDiskVignette() {
      var product = (typeof PRODUCTS !== "undefined" && state.selectedProduct)
        ? PRODUCTS.find(function(p) { return p.id === state.selectedProduct; })
        : null;
      var ar = (product && typeof getEffectiveAspectRatio === "function")
        ? getEffectiveAspectRatio(product)
        : null;
      var W = ar ? ar.w : 1;
      var H = ar ? ar.h : 1;
      var maxDim = Math.max(W, H);
      var minDim = Math.min(W, H);
      var diag = Math.sqrt(W * W + H * H);
      // 0.78125 = 2 · 960 / (4096 · 0.6) = 2 · solar-radius-arcsec /
      // FITS-extent-arcsec. The factor of 2 cancels the renderer's
      // ½ in maxR. For round products the renderer's maxR is
      // min/2 (inscribed circle radius) instead of diag/2, so the
      // ratio divisor changes.
      var ratio = _isCircularSelectedProduct()
        ? (0.78125 * maxDim / minDim)
        : (0.78125 * maxDim / diag);
      var v = (1 - ratio) * 100 / 0.9;
      // Slider snaps to integers; round so the preset value
      // round-trips cleanly through the slider→state→preset path.
      return Math.max(0, Math.min(100, Math.round(v)));
    }
    // Crop-edge presets, per-axis. The crop-edge sliders go 0–100;
    // 38 reads as a clear softness without eating much of the print
    // area. (Started at 75; user feedback was that was too aggressive.)
    var CROP_EDGE_MODES = {
      hard: 0,
      soft: 38,
    };

    function applyCropMode(modeName) {
      var entry = CROP_MODES[modeName];
      if (entry == null) return;
      // `full` is a function (depends on current product + image); others are
      // plain numbers. Resolve lazily so product switches pick the right fit.
      var zoom = (typeof entry === "function") ? entry() : entry;
      state.cropZoom = zoom;
      var cs = $("#cropSlider"), cv = $("#cropVal");
      if (cs) { cs.value = zoom; cv.textContent = zoom + "%"; }
      _syncPresetActiveButtons();
      applyCanvasView();
      renderCanvas();
      scheduleMockupRefresh();
    }

    function applyVignetteEdgeMode(modeName) {
      var w = VIGNETTE_EDGE_MODES[modeName];
      if (w == null) return;
      state.vignetteWidth = w;
      var vws = $("#vigWidthSlider"), vwv = $("#vigWidthVal");
      if (vws) { vws.value = w; vwv.textContent = w; }
      _syncPresetActiveButtons();
      applyCanvasView();
      renderCanvas();
      scheduleMockupRefresh();
    }

    function applyVignetteRadiusMode(modeName) {
      var entry = VIGNETTE_RADIUS_MODES[modeName];
      if (entry == null) return;
      // disk is a function (depends on the selected product's aspect
      // ratio); the other modes are plain numbers. Resolve lazily so
      // switching products picks up the right disk-radius value.
      var v = (typeof entry === "function") ? entry() : entry;
      state.vignette = v;
      // vignetteSlider stores 100 - intensity (per existing convention at line 2609)
      var vs = $("#vignetteSlider"),  vv  = $("#vignetteVal");
      if (vs)   { vs.value   = 100 - v; vv.textContent   = v; }
      _syncPresetActiveButtons();
      applyCanvasView();
      renderCanvas();
      scheduleMockupRefresh();
    }

    // Crop-edge feather presets, per axis. Sets only its own state field
    // and re-syncs the corresponding slider; the other axis is untouched.
    function applyCropEdgeXMode(modeName) {
      var v = CROP_EDGE_MODES[modeName];
      if (v == null) return;
      state.cropEdgeFeatherX = v;
      var s = $("#cropEdgeXSlider"), val = $("#cropEdgeXVal");
      if (s) { s.value = v; val.textContent = v; }
      _syncPresetActiveButtons();
      applyCanvasView();
      renderCanvas();
      scheduleMockupRefresh();
    }
    function applyCropEdgeYMode(modeName) {
      var v = CROP_EDGE_MODES[modeName];
      if (v == null) return;
      state.cropEdgeFeatherY = v;
      var s = $("#cropEdgeYSlider"), val = $("#cropEdgeYVal");
      if (s) { s.value = v; val.textContent = v; }
      _syncPresetActiveButtons();
      applyCanvasView();
      renderCanvas();
      scheduleMockupRefresh();
    }

    // Highlight the preset button that currently matches state, so the user
    // can see which mode is active without reading slider values.
    function _syncPresetActiveButtons() {
      var cropMode = null;
      Object.keys(CROP_MODES).forEach(function(k) {
        var val = CROP_MODES[k];
        var target = (typeof val === "function") ? val() : val;
        if (state.cropZoom === target) cropMode = k;
      });
      document.querySelectorAll(".preset-btn[data-crop]").forEach(function(btn) {
        btn.classList.toggle("active", btn.dataset.crop === cropMode);
      });
      var vigEdgeMode = null;
      Object.keys(VIGNETTE_EDGE_MODES).forEach(function(k) {
        if (state.vignetteWidth === VIGNETTE_EDGE_MODES[k]) vigEdgeMode = k;
      });
      document.querySelectorAll(".preset-btn[data-vignette-edge]").forEach(function(btn) {
        btn.classList.toggle("active", btn.dataset.vignetteEdge === vigEdgeMode);
      });
      var vigRadiusMode = null;
      Object.keys(VIGNETTE_RADIUS_MODES).forEach(function(k) {
        var entry = VIGNETTE_RADIUS_MODES[k];
        var target = (typeof entry === "function") ? entry() : entry;
        if (state.vignette === target) vigRadiusMode = k;
      });
      document.querySelectorAll(".preset-btn[data-vignette-radius]").forEach(function(btn) {
        btn.classList.toggle("active", btn.dataset.vignetteRadius === vigRadiusMode);
      });
      // Crop-edge X / Y presets
      var cexMode = null, ceyMode = null;
      Object.keys(CROP_EDGE_MODES).forEach(function(k) {
        if ((state.cropEdgeFeatherX || 0) === CROP_EDGE_MODES[k]) cexMode = k;
        if ((state.cropEdgeFeatherY || 0) === CROP_EDGE_MODES[k]) ceyMode = k;
      });
      document.querySelectorAll(".preset-btn[data-crop-edge-x]").forEach(function(btn) {
        btn.classList.toggle("active", btn.dataset.cropEdgeX === cexMode);
      });
      document.querySelectorAll(".preset-btn[data-crop-edge-y]").forEach(function(btn) {
        btn.classList.toggle("active", btn.dataset.cropEdgeY === ceyMode);
      });
    }

    document.querySelectorAll(".preset-btn[data-crop]").forEach(function(btn) {
      btn.addEventListener("click", function() { applyCropMode(this.dataset.crop); });
    });
    document.querySelectorAll(".preset-btn[data-vignette-edge]").forEach(function(btn) {
      btn.addEventListener("click", function() { applyVignetteEdgeMode(this.dataset.vignetteEdge); });
    });
    document.querySelectorAll(".preset-btn[data-vignette-radius]").forEach(function(btn) {
      btn.addEventListener("click", function() { applyVignetteRadiusMode(this.dataset.vignetteRadius); });
    });
    document.querySelectorAll(".preset-btn[data-crop-edge-x]").forEach(function(btn) {
      btn.addEventListener("click", function() { applyCropEdgeXMode(this.dataset.cropEdgeX); });
    });
    document.querySelectorAll(".preset-btn[data-crop-edge-y]").forEach(function(btn) {
      btn.addEventListener("click", function() { applyCropEdgeYMode(this.dataset.cropEdgeY); });
    });
    // Initial sync so buttons reflect default state on load.
    _syncPresetActiveButtons();

    // ── Frame-border overlay checkbox ────────────────────────────
    var showOverlayCheck = document.getElementById("showOverlayCheck");
    if (showOverlayCheck) {
      showOverlayCheck.checked = state.showOverlay !== false;
      showOverlayCheck.addEventListener("change", function() {
        state.showOverlay = showOverlayCheck.checked;
        renderCanvas();
      });
    }

    // ── Guide-lines checkbox ──────────────────────────────────────
    var showGuidesCheck = document.getElementById("showGuidesCheck");
    if (showGuidesCheck) {
      showGuidesCheck.checked = !!state.showGuides;
      showGuidesCheck.addEventListener("change", function() {
        state.showGuides = showGuidesCheck.checked;
        renderCanvas();
      });
    }

    // ── Vignette fade: filter-style toggle (transparent / black / white / mode / custom) ──
    function updateMatchButtonColor() {
      var modeOpt = document.querySelector(".filter-opt-mode");
      if (!modeOpt) return;
      if (modeOpt.classList.contains("active") || (modeOpt.querySelector('input[name="vignetteFade"]') && modeOpt.querySelector('input[name="vignetteFade"]').checked)) {
        modeOpt.style.background = "";
        modeOpt.style.color = "";
        return;
      }
      var r = state._vignetteModeR !== undefined ? state._vignetteModeR : 128;
      var g = state._vignetteModeG !== undefined ? state._vignetteModeG : 128;
      var b = state._vignetteModeB !== undefined ? state._vignetteModeB : 128;
      var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      modeOpt.style.background = "rgb(" + r + "," + g + "," + b + ")";
      modeOpt.style.color = lum < 0.5 ? "#fff" : "#000";
    }
    function syncVignetteFadeUI() {
      var toggle = document.getElementById("vignetteFadeToggle");
      if (!toggle) return;
      var current = state.vignetteFade || "black";
      toggle.querySelectorAll(".filter-opt").forEach(function(opt) {
        var radio = opt.querySelector('input[name="vignetteFade"]');
        if (radio) {
          if (radio.value === current) radio.checked = true;
          opt.classList.toggle("active", radio.checked);
        }
      });
      var picker = $("#vignetteFadeColorPicker");
      if (picker) picker.value = state.vignetteFadeColor || "#000000";
      var colorOpt = toggle.querySelector(".filter-opt-color");
      if (colorOpt) {
        var hex = (state.vignetteFadeColor || "#000000").replace(/^#/, "");
        colorOpt.style.background = "#" + hex;
        var r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
        var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        colorOpt.style.color = lum < 0.5 ? "#fff" : "#000";
      }
      if (typeof updateMatchButtonColor === "function") updateMatchButtonColor();
    }
    var vignetteFadeToggle = document.getElementById("vignetteFadeToggle");
    if (vignetteFadeToggle) {
      vignetteFadeToggle.addEventListener("change", function(e) {
        if (e.target.name !== "vignetteFade") return;
        state.vignetteFade = e.target.value || "transparent";
        syncVignetteFadeUI();
        renderCanvas();
        scheduleMockupRefresh();
      });
    }
    var vignetteFadeColorPicker = $("#vignetteFadeColorPicker");
    if (vignetteFadeColorPicker) {
      vignetteFadeColorPicker.addEventListener("click", function() {
        // When switching to Custom, seed the picker with the current "match" (mode) colour
        // so the user starts from the dominant canvas colour instead of plain black.
        if (state.vignetteFade !== "custom") {
          var mr = state._vignetteModeR !== undefined ? state._vignetteModeR : 0;
          var mg = state._vignetteModeG !== undefined ? state._vignetteModeG : 0;
          var mb = state._vignetteModeB !== undefined ? state._vignetteModeB : 0;
          var modeHex = "#" +
            ("0" + Math.max(0, Math.min(255, mr)).toString(16)).slice(-2) +
            ("0" + Math.max(0, Math.min(255, mg)).toString(16)).slice(-2) +
            ("0" + Math.max(0, Math.min(255, mb)).toString(16)).slice(-2);
          state.vignetteFadeColor = modeHex;
          vignetteFadeColorPicker.value = modeHex;
        }
        state.vignetteFade = "custom";
        var toggle = document.getElementById("vignetteFadeToggle");
        if (toggle) {
          var radio = toggle.querySelector('input[name="vignetteFade"][value="custom"]');
          if (radio) radio.checked = true;
          syncVignetteFadeUI();
        }
        renderCanvas();
        scheduleMockupRefresh();
      });
      vignetteFadeColorPicker.addEventListener("input", function() {
        state.vignetteFadeColor = vignetteFadeColorPicker.value;
        syncVignetteFadeUI();
        if (state.vignetteFade === "custom") {
          renderCanvas();
          scheduleMockupRefresh();
        }
      });
      vignetteFadeColorPicker.addEventListener("change", function() {
        syncVignetteFadeUI();
        if (state.vignetteFade === "custom") {
          renderCanvas();
          scheduleMockupRefresh();
        }
      });
    }

    // ── Crop edge: feather the edges of the crop viewport ──
    // The X/Y feather is now baked into the pixel data inside
    // renderCanvas() so it propagates to mockups and exports. This
    // function used to also apply an SVG mask via CSS for the editor
    // canvas — now redundant and would double the effect, so we just
    // clear any leftover mask styles. Kept as a callable function so
    // other code paths that still call it don't need to change.
    function applyCropEdgeMask() {
      if (!solarCanvas) return;
      solarCanvas.style.maskImage = "";
      solarCanvas.style.maskSize = "";
      solarCanvas.style.maskRepeat = "";
      solarCanvas.style.webkitMaskImage = "";
      solarCanvas.style.webkitMaskSize = "";
      solarCanvas.style.webkitMaskRepeat = "";
    }
    var cropEdgeXSlider = $("#cropEdgeXSlider");
    var cropEdgeXVal = $("#cropEdgeXVal");
    if (cropEdgeXSlider) {
      cropEdgeXSlider.addEventListener("input", function() {
        state.cropEdgeFeatherX = parseInt(cropEdgeXSlider.value, 10);
        cropEdgeXVal.textContent = state.cropEdgeFeatherX;
        // Re-render the canvas so the new feather bakes into the pixel
        // data — the mockup snapshot reads the canvas directly, so the
        // edge fade now propagates into product cards / preview pane
        // (the previous CSS-only mask only affected the editor view).
        applyCropEdgeMask();
        if (typeof _syncPresetActiveButtons === "function") _syncPresetActiveButtons();
        scheduleCanvasRender();
        scheduleMockupRefresh();
      });
    }
    var cropEdgeYSlider = $("#cropEdgeYSlider");
    var cropEdgeYVal = $("#cropEdgeYVal");
    if (cropEdgeYSlider) {
      cropEdgeYSlider.addEventListener("input", function() {
        state.cropEdgeFeatherY = parseInt(cropEdgeYSlider.value, 10);
        cropEdgeYVal.textContent = state.cropEdgeFeatherY;
        applyCropEdgeMask();
        if (typeof _syncPresetActiveButtons === "function") _syncPresetActiveButtons();
        scheduleCanvasRender();
        scheduleMockupRefresh();
      });
    }

    // Crop slider and pan control the crop box (drawn on canvas); no CSS transform.
    function applyCanvasView() {
      if (!solarCanvas) return;
      solarCanvas.style.transform = "none";
    }
    var cropSlider = $("#cropSlider");
    var cropVal = $("#cropVal");
    if (cropSlider) {
      cropSlider.addEventListener("input", function() {
        var pct = parseInt(cropSlider.value, 10);
        state.cropZoom = pct;
        cropVal.textContent = pct + "%";
        applyCanvasView();
        scheduleCanvasRender();
        scheduleMockupRefresh();
      });
    }

    // ── Text tool ───────────────────────────────────────────────
    var textToolPanel = $("#textToolPanel");
    var textInput = $("#textInput");
    var textSizeSlider = $("#textSizeSlider");
    var textSizeVal = $("#textSizeVal");
    var textFontSelect = $("#textFontSelect");
    var textColorPicker = $("#textColorPicker");
    var textStrokePicker = $("#textStrokePicker");
    var textStrokeWidthSlider = $("#textStrokeWidth");
    var textStrokeVal = $("#textStrokeVal");

    // Populate font dropdown from catalog
    populateFontSelect();
    populateClockNumbersFontSelect();
    var textDragging = false;
    var textDragOffsetX = 0;
    var textDragOffsetY = 0;

    function enterTextMode() {
      state.textMode = true;
      document.querySelector('[data-tool="text"]').classList.add("active");
      textToolPanel.classList.remove("hidden");
      var clockPanel = document.getElementById("tabPanel_clock");
      if (clockPanel) clockPanel.classList.add("hidden");

      // Initialise overlay at centre of current canvas. Both legacy
      // absolute (x/y/size) AND normalised (xNorm/yNorm/sizeNorm) are
      // stored — the render path prefers norm, the slider readout still
      // shows the absolute slider value the user picked.
      if (!state.textOverlay) {
        var _sliderSize = parseInt(textSizeSlider.value, 10);
        state.textOverlay = {
          text: textInput.value || "Hello Sun",
          x: solarCanvas.width / 2,
          y: solarCanvas.height / 2,
          xNorm: 0.5,
          yNorm: 0.5,
          size: _sliderSize,
          sizeNorm: _sliderSize / _TEXT_REF_SIZE,
          font: textFontSelect.value,
          color: textColorPicker.value,
          strokeColor: textStrokePicker.value,
          strokeWidth: parseInt(textStrokeWidthSlider.value, 10),
          shadow: { enabled: false, offsetX: 3, offsetY: 3, blur: 6, color: "#000000" },
          arc: { enabled: false, radius: 200 },
          outlined: false
        };
        if (!textInput.value) textInput.value = "Hello Sun";
      }

      solarCanvas.classList.add("text-dragging");
      renderCanvas();
      if (typeof _checkTextOverflow === "function") _checkTextOverflow();
    }

    function exitTextMode() {
      state.textMode = false;
      state.textOverlay = null;
      document.querySelector('[data-tool="text"]').classList.remove("active");
      textToolPanel.classList.add("hidden");
      solarCanvas.classList.remove("text-dragging");
      renderCanvas();
      if (typeof _checkTextOverflow === "function") _checkTextOverflow();
    }

    // Live-update text overlay as the user types / changes controls.
    // Uses the rAF-coalesced path so rapid slider/input events don't pile up
    // synchronous canvas repaints while the user is still moving the thumb.
    function syncTextOverlay() {
      if (!state.textOverlay) return;
      var sliderSize = parseInt(textSizeSlider.value, 10);
      state.textOverlay.text = textInput.value;
      state.textOverlay.size = sliderSize;
      // Keep the normalised size in lockstep with the slider so the
      // text scales correctly on canvas-size changes (HQ swap, snapshot).
      state.textOverlay.sizeNorm = sliderSize / _TEXT_REF_SIZE;
      state.textOverlay.font = textFontSelect.value;
      state.textOverlay.color = textColorPicker.value;
      state.textOverlay.strokeColor = textStrokePicker.value;
      state.textOverlay.strokeWidth = parseInt(textStrokeWidthSlider.value, 10);
      scheduleCanvasRender();
      if (typeof _checkTextOverflow === "function") _checkTextOverflow();
    }

    textInput.addEventListener("input", syncTextOverlay);
    textSizeSlider.addEventListener("input", function() {
      textSizeVal.textContent = textSizeSlider.value;
      syncTextOverlay();
    });
    textFontSelect.addEventListener("change", function() {
      var entry = FONT_CATALOG.find(function(f) { return f.name === textFontSelect.value; });
      if (entry && !loadedFonts[entry.name]) {
        loadGoogleFont(entry).then(function() { syncTextOverlay(); });
      } else {
        syncTextOverlay();
      }
    });
    textColorPicker.addEventListener("input", syncTextOverlay);
    textStrokePicker.addEventListener("input", syncTextOverlay);
    textStrokeWidthSlider.addEventListener("input", function() {
      textStrokeVal.textContent = textStrokeWidthSlider.value;
      syncTextOverlay();
    });

    // ── Text effect controls ───────────────────────────────────
    var textShadowToggle = $("#textShadowToggle");
    var textShadowColor = $("#textShadowColor");
    var textShadowBlur = $("#textShadowBlur");
    var textShadowBlurVal = $("#textShadowBlurVal");
    var textArcToggle = $("#textArcToggle");
    var textArcRadius = $("#textArcRadius");
    var textArcRadiusVal = $("#textArcRadiusVal");
    var textOutlineToggle = $("#textOutlineToggle");

    textShadowToggle.addEventListener("change", function() {
      if (state.textOverlay) state.textOverlay.shadow.enabled = textShadowToggle.checked;
      syncTextOverlay();
    });
    textShadowColor.addEventListener("input", function() {
      if (state.textOverlay) state.textOverlay.shadow.color = textShadowColor.value;
      syncTextOverlay();
    });
    textShadowBlur.addEventListener("input", function() {
      textShadowBlurVal.textContent = textShadowBlur.value;
      if (state.textOverlay) state.textOverlay.shadow.blur = parseInt(textShadowBlur.value, 10);
      syncTextOverlay();
    });
    textArcToggle.addEventListener("change", function() {
      if (state.textOverlay) state.textOverlay.arc.enabled = textArcToggle.checked;
      syncTextOverlay();
    });
    textArcRadius.addEventListener("input", function() {
      textArcRadiusVal.textContent = textArcRadius.value;
      if (state.textOverlay) state.textOverlay.arc.radius = parseInt(textArcRadius.value, 10);
      syncTextOverlay();
    });
    textOutlineToggle.addEventListener("change", function() {
      if (state.textOverlay) state.textOverlay.outlined = textOutlineToggle.checked;
      syncTextOverlay();
    });

    // ── Arc text renderer ──────────────────────────────────────
    function drawArcText(ctx, tov) {
      var text = tov.text;
      var radius = tov.arc.radius;
      // Use the resolved pixel coords (set by _resolveTextPx in the
      // caller) so arc text follows canvas-size changes the same way
      // straight text does.
      var centerX = (tov._pixelX != null) ? tov._pixelX : tov.x;
      var centerY = ((tov._pixelY != null) ? tov._pixelY : tov.y) + radius; // arc center is below the text anchor

      // Measure each character for proper angular spacing
      var chars = text.split("");
      var charWidths = chars.map(function(c) { return ctx.measureText(c).width; });
      var totalWidth = charWidths.reduce(function(a, b) { return a + b; }, 0);

      // Total angle the text spans; start centered
      var totalAngle = totalWidth / radius;
      var currentAngle = -Math.PI / 2 - totalAngle / 2; // start at top, centered

      chars.forEach(function(ch, i) {
        var halfChar = charWidths[i] / 2;
        currentAngle += halfChar / radius;

        ctx.save();
        ctx.translate(
          centerX + radius * Math.cos(currentAngle),
          centerY + radius * Math.sin(currentAngle)
        );
        ctx.rotate(currentAngle + Math.PI / 2);

        if (tov.strokeWidth > 0) {
          ctx.strokeStyle = tov.strokeColor;
          ctx.lineWidth = tov.strokeWidth * 2;
          ctx.lineJoin = "round";
          ctx.strokeText(ch, 0, 0);
        }
        if (!tov.outlined) {
          ctx.fillStyle = tov.color;
          ctx.fillText(ch, 0, 0);
        }

        ctx.restore();
        currentAngle += halfChar / radius;
      });
    }

    // Apply text — non-destructive. The overlay stays in state.textOverlay and
    // is re-rendered every frame in renderCanvas(). At checkout, getCanvasBase64
    // re-renders with _burningCanvas=true (which strips editing aids like the
    // frame border) and captures the text overlay into the uploaded image.
    // This keeps text editable right up until checkout — the user can change
    // wording, font, color, or position at any time without losing quality.
    $("#applyText").addEventListener("click", function() {
      if (!state.textOverlay || !state.textOverlay.text) {
        showToast("Enter some text first.", "error");
        return;
      }
      // Leave the overlay in place and just close the panel. Exit text-editing
      // mode so the canvas stops being draggable as "text mode".
      state.textMode = false;
      textToolPanel.classList.add("hidden");
      solarCanvas.classList.remove("text-dragging");
      // Swap the Text tool button back to "+ Text" so the user knows they can
      // reopen the panel to edit or clear the text overlay.
      var textBtn = document.querySelector('[data-tool="text"]');
      if (textBtn) {
        textBtn.classList.remove("active");
        textBtn.innerHTML = '<i class="fas fa-font"></i> Edit Text';
      }
      renderCanvas();
      showToast("Text applied. It stays editable — click Edit Text to change it, or it will be printed as-is.");
    });

    // Cancel text overlay
    $("#cancelText").addEventListener("click", function() {
      exitTextMode();
    });

    // ── Timestamp tool ─────────────────────────────────────────
    // Toggle, not a modal: flips state.timestampStamp and re-renders.
    // Caption text is composed at draw time from date + wavelength so
    // it stays correct if the user changes either after toggling on.
    var toolTimestampBtn = document.getElementById("toolTimestampBtn");
    var timestampPosGroup = document.getElementById("timestampPosGroup");
    if (toolTimestampBtn) {
      function _syncTimestampBtn() {
        toolTimestampBtn.classList.toggle("active", !!state.timestampStamp);
        if (timestampPosGroup) timestampPosGroup.classList.toggle("hidden", !state.timestampStamp);
      }
      _syncTimestampBtn();
      toolTimestampBtn.addEventListener("click", function() {
        state.timestampStamp = !state.timestampStamp;
        _syncTimestampBtn();
        if (state.timestampStamp && (!dateInput.value || !state.wavelength)) {
          showToast("Pick an image first so the caption can read its timestamp.", "error");
        }
        renderCanvas();
        scheduleMockupRefresh();
      });
    }
    // Position picker: 6 radios, one per top/bottom × left/center/right
    // anchor. Mark the matching radio on load (default bottom-right) and
    // re-render on change. The actual placement math lives in renderCanvas.
    if (timestampPosGroup) {
      var _posRadios = timestampPosGroup.querySelectorAll('input[type="radio"][name="timestampPos"]');
      _posRadios.forEach(function(rb) {
        if (rb.value === (state.timestampPos || "bottom-right")) rb.checked = true;
        rb.addEventListener("change", function() {
          if (!rb.checked) return;
          state.timestampPos = rb.value;
          renderCanvas();
          scheduleMockupRefresh();
        });
      });
    }
    // Vertical-offset slider — nudges the caption inward from the chosen
    // vertical anchor (0..100 → 0..30% of the canvas's shorter side).
    var tsOffsetSlider = document.getElementById("timestampOffsetSlider");
    var tsOffsetValEl = document.getElementById("timestampOffsetVal");
    if (tsOffsetSlider && tsOffsetValEl) {
      tsOffsetSlider.value = state.timestampVOffset || 0;
      tsOffsetValEl.textContent = tsOffsetSlider.value;
      tsOffsetSlider.addEventListener("input", function() {
        state.timestampVOffset = parseInt(tsOffsetSlider.value, 10) || 0;
        tsOffsetValEl.textContent = state.timestampVOffset;
        renderCanvas();
        scheduleMockupRefresh();
      });
    }
    // Caption size (50..250% of the default) and color.
    var tsSizeSlider = document.getElementById("timestampSizeSlider");
    var tsSizeValEl = document.getElementById("timestampSizeVal");
    if (tsSizeSlider && tsSizeValEl) {
      tsSizeSlider.value = state.timestampScale || 100;
      tsSizeValEl.textContent = tsSizeSlider.value + "%";
      tsSizeSlider.addEventListener("input", function() {
        state.timestampScale = parseInt(tsSizeSlider.value, 10) || 100;
        tsSizeValEl.textContent = state.timestampScale + "%";
        renderCanvas();
        scheduleMockupRefresh();
      });
    }
    var tsColorPicker = document.getElementById("timestampColorPicker");
    if (tsColorPicker) {
      tsColorPicker.value = state.timestampColor || "#ffffff";
      tsColorPicker.addEventListener("input", function() {
        state.timestampColor = tsColorPicker.value;
        renderCanvas();
        scheduleMockupRefresh();
      });
    }

    // ── Clock numbers panel (wall_clock only) ───────────────────
    var clockNumbersPanel = document.getElementById("clockNumbersPanel");
    var clockNumbersFontSelect = document.getElementById("clockNumbersFontSelect");
    var clockNumbersColorPicker = document.getElementById("clockNumbersColorPicker");
    var clockNumbersStrokePicker = document.getElementById("clockNumbersStrokePicker");
    var clockNumbersStrokeWidth = document.getElementById("clockNumbersStrokeWidth");
    var clockNumbersStrokeVal = document.getElementById("clockNumbersStrokeVal");
    var clockNumbersSizeSlider = document.getElementById("clockNumbersSizeSlider");
    var clockNumbersSizeVal = document.getElementById("clockNumbersSizeVal");
    var clockNumbersRadiusSlider = document.getElementById("clockNumbersRadiusSlider");
    var clockNumbersRadiusVal = document.getElementById("clockNumbersRadiusVal");
    var clockNumbersStyleSelect = document.getElementById("clockNumbersStyleSelect");
    var ROMAN_NUMERALS = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
    function applyClockNumbersFromPanel() {
      state.clockNumbers = {
        font: clockNumbersFontSelect ? clockNumbersFontSelect.value : "Inter",
        color: clockNumbersColorPicker ? clockNumbersColorPicker.value : "#ffffff",
        strokeColor: clockNumbersStrokePicker ? clockNumbersStrokePicker.value : "#000000",
        strokeWidth: clockNumbersStrokeWidth ? parseInt(clockNumbersStrokeWidth.value, 10) : 2,
        size: clockNumbersSizeSlider ? parseInt(clockNumbersSizeSlider.value, 10) : 50,
        radiusPct: clockNumbersRadiusSlider ? parseInt(clockNumbersRadiusSlider.value, 10) : 80,
        style: clockNumbersStyleSelect ? clockNumbersStyleSelect.value : "arabic"
      };
      renderCanvas();
    }
    function liveUpdateClockNumbers() {
      applyClockNumbersFromPanel();
      // applyClockNumbersFromPanel calls renderCanvas (main editor) but the
      // mock mockups (live preview pane + product cards' canvas thumbs) are
      // separate paint paths. Refresh both so the user sees the numerals in
      // their fast preview, not only in the editor canvas.
      if (typeof refreshLivePreview === "function") refreshLivePreview();
      if (typeof scheduleMockupRefresh === "function") scheduleMockupRefresh();
    }
    if (clockNumbersStrokeWidth && clockNumbersStrokeVal) {
      clockNumbersStrokeWidth.addEventListener("input", function() {
        clockNumbersStrokeVal.textContent = clockNumbersStrokeWidth.value;
        liveUpdateClockNumbers();
      });
    }
    if (clockNumbersSizeSlider && clockNumbersSizeVal) {
      clockNumbersSizeSlider.addEventListener("input", function() {
        clockNumbersSizeVal.textContent = clockNumbersSizeSlider.value;
        liveUpdateClockNumbers();
      });
    }
    if (clockNumbersRadiusSlider && clockNumbersRadiusVal) {
      clockNumbersRadiusSlider.addEventListener("input", function() {
        clockNumbersRadiusVal.textContent = clockNumbersRadiusSlider.value + "%";
        liveUpdateClockNumbers();
      });
    }
    if (clockNumbersFontSelect) clockNumbersFontSelect.addEventListener("change", liveUpdateClockNumbers);
    if (clockNumbersColorPicker) clockNumbersColorPicker.addEventListener("input", liveUpdateClockNumbers);
    if (clockNumbersStrokePicker) clockNumbersStrokePicker.addEventListener("input", liveUpdateClockNumbers);
    if (clockNumbersStyleSelect) clockNumbersStyleSelect.addEventListener("change", liveUpdateClockNumbers);
    // Burn button removed: the numerals are kept as a live, non-destructive
    // overlay so users can revisit the panel and change them later. The
    // Hide-numerals button below sets state.clockNumbers = null when the
    // user wants the face bare.

    // ── Clock-numeral colour presets ───────────────────────────
    // Quick-pick row above the colour picker: Black / White / Mode /
    // Lighter Mode. "Mode" reads the dominant-image RGB the vignette
    // pixel pass already computes (state._vignetteModeR/G/B), so it's
    // always available as soon as the user has looked at the image
    // with any pixel-touching effect enabled. "Lighter Mode" mixes
    // that toward white so the numerals read clearly on a darker
    // version of the same colour palette.
    function _rgbToHex(r, g, b) {
      function h(n) {
        var v = Math.max(0, Math.min(255, Math.round(n))).toString(16);
        return v.length === 1 ? "0" + v : v;
      }
      return "#" + h(r) + h(g) + h(b);
    }
    // On-demand mode-colour computation. The existing pixel pass only
    // populates state._vignetteModeR/G/B when needsPixelWork is true
    // (any of brightness / contrast / saturation / vignette / crop-edge
    // feather active). If the user picks the Mode preset on an otherwise
    // untouched image, the cached value is missing — fall back to a
    // direct sample of the current canvas. Bucketed 3-bit-per-channel
    // histogram, identical convention to the pixel-pass version, but
    // applied to whatever's on solarCanvas right now.
    function _computeModeFromCanvas() {
      if (!solarCanvas || solarCanvas.width === 0) return null;
      try {
        var ctx2 = solarCanvas.getContext("2d");
        var img = ctx2.getImageData(0, 0, solarCanvas.width, solarCanvas.height);
        var d = img.data;
        var step = 32; // every 32nd pixel — plenty for a histogram of ~50k samples on a 1536² canvas
        var buckets = {};
        var maxCount = 0;
        var maxKey = "16,16,16";
        for (var si = 0; si < d.length; si += 4 * step) {
          var aa = d[si + 3];
          if (aa < 128) continue;
          var rr = d[si], gg = d[si + 1], bb = d[si + 2];
          if (rr <= 25 && gg <= 25 && bb <= 25) continue;
          if (rr >= 230 && gg >= 230 && bb >= 230) continue;
          var key = (rr >> 3) + "," + (gg >> 3) + "," + (bb >> 3);
          buckets[key] = (buckets[key] || 0) + 1;
          if (buckets[key] > maxCount) { maxCount = buckets[key]; maxKey = key; }
        }
        var parts = maxKey.split(",");
        return {
          r: (parseInt(parts[0], 10) << 3) + 4,
          g: (parseInt(parts[1], 10) << 3) + 4,
          b: (parseInt(parts[2], 10) << 3) + 4,
        };
      } catch (_e) {
        return null;
      }
    }
    function _modeColorHex() {
      var r = state._vignetteModeR;
      var g = state._vignetteModeG;
      var b = state._vignetteModeB;
      if (r == null || g == null || b == null) {
        var sampled = _computeModeFromCanvas();
        if (!sampled) return null;
        r = sampled.r; g = sampled.g; b = sampled.b;
        // Cache for "Lighter Mode" and other re-uses this frame.
        state._vignetteModeR = r;
        state._vignetteModeG = g;
        state._vignetteModeB = b;
      }
      return _rgbToHex(r, g, b);
    }
    function _lighterModeHex() {
      // Resolve the mode first (computes on-demand if not cached).
      if (!_modeColorHex()) return null;
      var r = state._vignetteModeR;
      var g = state._vignetteModeG;
      var b = state._vignetteModeB;
      // Mix 55% toward white — enough to lift a dark corona red toward
      // a peachy / pastel version that pops on the original mode bg.
      var mix = 0.55;
      return _rgbToHex(r + (255 - r) * mix, g + (255 - g) * mix, b + (255 - b) * mix);
    }
    function _resolveClockColorPreset(key) {
      if (key === "black") return "#000000";
      if (key === "white") return "#ffffff";
      if (key === "mode") return _modeColorHex();
      if (key === "lighter-mode") return _lighterModeHex();
      return null;
    }
    document.querySelectorAll(".clock-color-preset[data-clock-color]").forEach(function(btn) {
      btn.addEventListener("click", function() {
        var hex = _resolveClockColorPreset(btn.dataset.clockColor);
        if (!hex) {
          // Mode/Lighter Mode unavailable until the pixel pass has
          // computed the dominant colour. Nudge the user.
          if (typeof showToast === "function") {
            showToast("Pick a vignette or brightness setting first so we can read the image's dominant color.", "error");
          }
          return;
        }
        var picker = document.getElementById("clockNumbersColorPicker");
        if (picker) {
          picker.value = hex;
          picker.dispatchEvent(new Event("input", { bubbles: true }));
        }
        // Highlight the active preset (visual feedback that the click
        // landed). Any later picker-input clears the highlight since
        // we can't tell custom hexes apart from a stale preset.
        document.querySelectorAll(".clock-color-preset[data-clock-color]")
          .forEach(function(b) { b.classList.toggle("active", b === btn); });
      });
    });
    var _clockPickerEl = document.getElementById("clockNumbersColorPicker");
    if (_clockPickerEl) {
      _clockPickerEl.addEventListener("input", function() {
        document.querySelectorAll(".clock-color-preset[data-clock-color]")
          .forEach(function(b) { b.classList.remove("active"); });
      });
    }
    // Hide / Show toggle: flips state.clockNumbers between null (bare
    // face) and a seeded object (numerals visible). Stays inside the
    // clock tab so users can flip it on and off without navigating
    // away. Label + icon swap to match the current state.
    var cancelClockNumbersBtn = document.getElementById("cancelClockNumbers");
    function _syncClockToggleLabel() {
      if (!cancelClockNumbersBtn) return;
      var hasNums = !!state.clockNumbers;
      cancelClockNumbersBtn.innerHTML = hasNums
        ? '<i class="fas fa-eye-slash"></i> Hide numerals'
        : '<i class="fas fa-eye"></i> Show numerals';
    }
    _syncClockToggleLabel();
    if (cancelClockNumbersBtn) cancelClockNumbersBtn.addEventListener("click", function() {
      if (state.clockNumbers) {
        state.clockNumbers = null;
      } else if (typeof applyClockNumbersFromPanel === "function") {
        applyClockNumbersFromPanel();
      }
      _syncClockToggleLabel();
      renderCanvas();
      if (typeof scheduleMockupRefresh === "function") scheduleMockupRefresh();
    });

    // ── Text drag handling on canvas ───────────────────────────
    // Resolve text-overlay position + size from normalised storage into
    // pixel coords for the given canvas. Falls back to the legacy
    // absolute fields if the overlay was created before normalisation
    // landed (or via a path that hasn't been updated yet) — in that
    // case we ALSO write back the normalised fields so subsequent
    // renders / drags use the correct reference. Sets tov._pixelX,
    // tov._pixelY, tov._pixelSize.
    var _TEXT_REF_SIZE = 512;  // historical default canvas dim
    function _resolveTextPx(tov, cw, ch) {
      if (!tov) return;
      var refMin = Math.min(cw, ch) || _TEXT_REF_SIZE;
      // Position: norm if present, else infer from absolute / centre.
      if (tov.xNorm == null || tov.yNorm == null) {
        var refX = (tov.x != null) ? tov.x : cw / 2;
        var refY = (tov.y != null) ? tov.y : ch / 2;
        // Treat legacy absolute coords as relative to the current
        // canvas size — best we can do without knowing the size at
        // which they were set. Subsequent edits will re-normalise.
        tov.xNorm = refX / cw;
        tov.yNorm = refY / ch;
      }
      if (tov.sizeNorm == null) {
        // Slider values are interpreted relative to a 512-px reference
        // canvas so the same "48" stays visually proportional across
        // 512 preview vs 1536 HQ vs 4000 export.
        tov.sizeNorm = (tov.size != null ? tov.size : 48) / _TEXT_REF_SIZE;
      }
      tov._pixelX = tov.xNorm * cw;
      tov._pixelY = tov.yNorm * ch;
      tov._pixelSize = Math.max(4, tov.sizeNorm * refMin);
    }

    // ── Print-safety text-overflow warning ──────────────────────
    // Canvas-independent by design. The previous attempt (removed in
    // PR #27) measured against the live editor canvas from inside
    // renderCanvas, which is re-entrant from several paths — two
    // renders racing each other raced the warning flag too, and it
    // failed live verification twice. This version never touches
    // solarCanvas: it measures on a dedicated 1x1 offscreen canvas
    // using the SAME normalised ref-size math _resolveTextPx uses
    // (sizeNorm × _TEXT_REF_SIZE), so it moves in lockstep with the
    // actual print size at any resolution without depending on
    // whatever happens to be painted right now.
    var _textOverflowCtx = null;
    function _textOverflowMeasureWidth(text, font, pixelSize) {
      if (!_textOverflowCtx) {
        var c = document.createElement("canvas");
        c.width = 1;
        c.height = 1;
        _textOverflowCtx = c.getContext("2d");
      }
      // Mirror the real render's font string exactly (line ~7633) so a
      // measurement mismatch never makes the warning lie.
      _textOverflowCtx.font = "bold " + pixelSize + "px '" + font + "', sans-serif";
      return _textOverflowCtx.measureText(text).width;
    }
    function _checkTextOverflow() {
      var warnEl = document.getElementById("textOverflowWarn");
      if (!warnEl) return;
      var tov = state.textOverlay;
      var show = false;
      if (tov && tov.text) {
        var product = (typeof _currentSelectedProductObj === "function") ? _currentSelectedProductObj() : null;
        var ar = (product && typeof getEffectiveAspectRatio === "function" && getEffectiveAspectRatio(product)) || { w: 1, h: 1 };
        var refMin = _TEXT_REF_SIZE;
        var refW = (ar.w >= ar.h) ? refMin * (ar.w / ar.h) : refMin;
        var isCircle = !!(product && (product.id === "wall_clock" || product.printShape === "circle"));
        var sizeNorm = tov.sizeNorm != null ? tov.sizeNorm : (tov.size != null ? tov.size : 48) / _TEXT_REF_SIZE;
        var pixelSize = Math.max(4, sizeNorm * refMin);
        var textWidth = _textOverflowMeasureWidth(tov.text, tov.font || "Inter", pixelSize);
        // Text is drawn CENTER-ANCHORED at (xNorm, yNorm) — the check must
        // account for position, not just width. The old width-only check
        // never read xNorm at all, so a short caption dragged to the edge
        // hung half off the print with no warning (UX pass 2026-08-08).
        var cxN = tov.xNorm != null ? tov.xNorm : 0.5;
        var cyN = tov.yNorm != null ? tov.yNorm : 0.5;
        if (isCircle) {
          // Distance from disk center to the farthest corner of the text's
          // bounding box must stay inside the print-safe radius. 0.406, not
          // 0.46: the wall-clock mockup clips at arc(80,80,65) = 0.406·W,
          // and the old constant was ~13% too permissive against it.
          var radius = refMin * 0.406;
          var dxC = Math.abs(cxN - 0.5) * refMin + textWidth / 2;
          var dyC = Math.abs(cyN - 0.5) * refMin + pixelSize / 2;
          show = Math.sqrt(dxC * dxC + dyC * dyC) > radius;
        } else {
          var margin = 0.04; // 4% print-safe margin per side
          var left   = cxN * refW - textWidth / 2;
          var right  = cxN * refW + textWidth / 2;
          var top    = cyN * refMin - pixelSize / 2;
          var bottom = cyN * refMin + pixelSize / 2;
          show = left < refW * margin || right > refW * (1 - margin) ||
                 top < refMin * margin || bottom > refMin * (1 - margin);
        }
      }
      warnEl.classList.toggle("hidden", !show);
    }

    function isInsideText(canvasX, canvasY) {
      if (!state.textOverlay || !state.textOverlay.text) return false;
      var tov = state.textOverlay;
      // Ensure pixel coords are fresh for the current canvas.
      _resolveTextPx(tov, solarCanvas.width, solarCanvas.height);

      // Arc mode: use circular bounding region
      if (tov.arc && tov.arc.enabled) {
        var arcCenterY = tov._pixelY + tov.arc.radius;
        var dx = canvasX - tov._pixelX;
        var dy = canvasY - arcCenterY;
        var dist = Math.sqrt(dx * dx + dy * dy);
        return Math.abs(dist - tov.arc.radius) < tov._pixelSize * 1.2;
      }

      // Straight text: rectangle hit test
      var ctx = solarCanvas.getContext("2d");
      ctx.save();
      ctx.font = "bold " + tov._pixelSize + "px '" + tov.font + "', sans-serif";
      var metrics = ctx.measureText(tov.text);
      ctx.restore();
      var hw = metrics.width / 2;
      var hh = tov._pixelSize / 2;
      return canvasX >= tov._pixelX - hw && canvasX <= tov._pixelX + hw &&
             canvasY >= tov._pixelY - hh && canvasY <= tov._pixelY + hh;
    }

    var panDragging = false;
    var panStartClientX = 0;
    var panStartClientY = 0;
    var panStartCanvasX = 0;
    var panStartCanvasY = 0;
    var panStartPanX = 0;
    var panStartPanY = 0;
    function isPanToolActive() {
      var btn = document.querySelector('.edit-btn[data-tool="pan"]');
      return btn && btn.classList.contains("active");
    }

    function onCanvasPointerDown(e) {
      var clientX = e.touches ? e.touches[0].clientX : e.clientX;
      var clientY = e.touches ? e.touches[0].clientY : e.clientY;
      if (isPanToolActive() && !state.textMode && !state.cropping) {
        e.preventDefault();
        panDragging = true;
        panStartClientX = clientX;
        panStartClientY = clientY;
        var coords = getCanvasCoords(e);
        panStartCanvasX = coords.x;
        panStartCanvasY = coords.y;
        var ref = state.originalImage;
        var refW = ref ? (state.rotation % 180 !== 0 ? ref.naturalHeight : ref.naturalWidth) : 0;
        var refH = ref ? (state.rotation % 180 !== 0 ? ref.naturalWidth : ref.naturalHeight) : 0;
        panStartPanX = state.panX != null ? state.panX : (refW / 2);
        panStartPanY = state.panY != null ? state.panY : (refH / 2);
        solarCanvas.style.cursor = "grabbing";
        _attachDocDragListeners();
        return;
      }
      // Handle text dragging (takes priority over crop)
      if (state.textMode && state.textOverlay) {
        var coords = getCanvasCoords(e);
        if (isInsideText(coords.x, coords.y)) {
          e.preventDefault();
          textDragging = true;
          // Drag relative to the resolved pixel coords (which
          // isInsideText just refreshed) so a drag after a canvas
          // resize starts from where the text actually is on screen,
          // not from a stale absolute x/y.
          var _tov = state.textOverlay;
          textDragOffsetX = coords.x - (_tov._pixelX != null ? _tov._pixelX : _tov.x);
          textDragOffsetY = coords.y - (_tov._pixelY != null ? _tov._pixelY : _tov.y);
          _attachDocDragListeners();
          return;
        }
      }
    }

    function onCanvasPointerMove(e) {
      var clientX = e.touches ? e.touches[0].clientX : e.clientX;
      var clientY = e.touches ? e.touches[0].clientY : e.clientY;
      if (panDragging) {
        e.preventDefault();
        var cur = getCanvasCoords(e);
        var zoom = (state.cropZoom || 100) / 100;
        // getCanvasCoords returns CANVAS-pixel space. When canvas is scaled
        // up (HQ active), divide by state._canvasScale to project the delta
        // back into REF space — that's where state.panX lives.
        var cs = state._canvasScale || 1;
        state.panX = panStartPanX - (cur.x - panStartCanvasX) / (zoom * cs);
        state.panY = panStartPanY - (cur.y - panStartCanvasY) / (zoom * cs);
        applyCanvasView();
        scheduleCanvasRender();
        scheduleMockupRefresh();
        return;
      }
      if (textDragging && state.textOverlay) {
        e.preventDefault();
        var coords = getCanvasCoords(e);
        var newX = coords.x - textDragOffsetX;
        var newY = coords.y - textDragOffsetY;
        state.textOverlay.x = newX;
        state.textOverlay.y = newY;
        // Update normalised position so the drag survives a canvas
        // resize (HQ swap, mockup snapshot, export) — without this the
        // overlay drifted toward the upper-left whenever the canvas
        // dimensions changed after the drag.
        var _cw = solarCanvas.width || 1;
        var _ch = solarCanvas.height || 1;
        state.textOverlay.xNorm = newX / _cw;
        state.textOverlay.yNorm = newY / _ch;
        // Dragging is the ONE path that can push text out of the safe
        // area positionally — and was the one path that never re-checked
        // the overflow warning (UX pass 2026-08-08).
        if (typeof _checkTextOverflow === "function") _checkTextOverflow();
        scheduleCanvasRender();
        return;
      }
    }

    function onCanvasPointerUp() {
      if (panDragging) {
        panDragging = false;
        if (isPanToolActive()) solarCanvas.style.cursor = "grab";
        renderCanvas();
        scheduleMockupRefresh();
        return;
      }
      if (textDragging) {
        textDragging = false;
        return;
      }
    }

    // Unified canvas pointer handlers (text drag + crop drag + pan).
    // The pointerdown listeners stay on solarCanvas; the document-level
    // move/up listeners are attached only when a drag actually starts
    // and removed on drag end. The previous always-on `touchmove` with
    // {passive:false} forced the browser to wait on every page scroll
    // even when no drag was in progress — visible mobile sluggishness.
    solarCanvas.addEventListener("mousedown", onCanvasPointerDown);
    solarCanvas.addEventListener("touchstart", onCanvasPointerDown, { passive: false });

    function _attachDocDragListeners() {
      document.addEventListener("mousemove", onCanvasPointerMove);
      document.addEventListener("touchmove", onCanvasPointerMove, { passive: false });
      document.addEventListener("mouseup", _onCanvasDragEnd);
      document.addEventListener("touchend", _onCanvasDragEnd);
      document.addEventListener("touchcancel", _onCanvasDragEnd);
    }
    function _detachDocDragListeners() {
      document.removeEventListener("mousemove", onCanvasPointerMove);
      document.removeEventListener("touchmove", onCanvasPointerMove);
      document.removeEventListener("mouseup", _onCanvasDragEnd);
      document.removeEventListener("touchend", _onCanvasDragEnd);
      document.removeEventListener("touchcancel", _onCanvasDragEnd);
    }
    function _onCanvasDragEnd(e) {
      onCanvasPointerUp(e);
      _detachDocDragListeners();
    }

    // ── Pan via dragging the preview pane ──────────────────────
    // Originally added for mobile (F15) where #imageStage was
    // hidden under a CSS media query, leaving the existing pan
    // listeners on solarCanvas with no visible target. The same
    // condition now applies to single-preview-mode on every
    // viewport (#imageStage display:none via body class), so the
    // engage-gate accepts EITHER mobile OR single-preview-mode.
    //
    // Behaviour: drag inside the preview pane → compute delta in
    // REF (source-image) space → update state.panX/panY →
    // renderCanvas() (which redraws the hidden source canvas AND
    // refreshes the live preview at the end). Crop is determined
    // by product aspect ratio (no free-crop tool any more), so
    // pan is the only direct-on-canvas gesture the user needs.
    //
    // Excludes: close button, close button, and
    // every other interactive child (buttons / selects / inputs /
    // sliders) so their own pointer handlers stay reachable.
    var _mobilePanDragging = false;
    var _mobilePanStartX = 0, _mobilePanStartY = 0;
    var _mobilePanStartPanX = 0, _mobilePanStartPanY = 0;
    var _mobilePanCanvas = null;
    function _mobilePanShouldEngage(targetEl) {
      var isMobile = !!(window.matchMedia && window.matchMedia("(max-width: 749px)").matches);
      var isSinglePreview = document.body.classList.contains("single-preview-mode");
      if (!isMobile && !isSinglePreview) return false;
      if (state.cropping || state.textMode) return false;
      // Pan engages ONLY when the pointer actually lands on the live-
      // preview canvas — not on the chrome (header, padding, border)
      // around it. This frees pane-chrome clicks for other handlers,
      // most importantly the "drag-to-move" handler that runs in
      // popped-out mode: previously the pan gate matched any non-
      // button click inside the pane and starved the move handler.
      if (!targetEl || !targetEl.closest) return false;
      var canvas = document.getElementById("selectedProductPreview");
      canvas = canvas && canvas.querySelector("canvas.live-preview-canvas");
      if (!canvas) return false;
      if (canvas.style.display === "none") return false;
      // Click must land on (or inside) the live-preview canvas.
      var hit = targetEl.closest("canvas.live-preview-canvas");
      if (hit !== canvas) return false;
      return true;
    }
    function _mobilePanDown(e) {
      if (!_mobilePanShouldEngage(e.target)) return;
      var canvas = document.getElementById("selectedProductPreview")
        .querySelector("canvas.live-preview-canvas");
      if (!canvas) return;
      e.preventDefault();
      _mobilePanDragging = true;
      _mobilePanCanvas = canvas;
      _mobilePanStartX = e.clientX;
      _mobilePanStartY = e.clientY;
      var ref = state.originalImage;
      var refW = ref ? (state.rotation % 180 !== 0 ? ref.naturalHeight : ref.naturalWidth) : 1024;
      var refH = ref ? (state.rotation % 180 !== 0 ? ref.naturalWidth : ref.naturalHeight) : 1024;
      _mobilePanStartPanX = state.panX != null ? state.panX : (refW / 2);
      _mobilePanStartPanY = state.panY != null ? state.panY : (refH / 2);
      canvas.style.cursor = "grabbing";
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_e) {}
    }
    function _mobilePanMove(e) {
      if (!_mobilePanDragging || !_mobilePanCanvas) return;
      e.preventDefault();
      var rect = _mobilePanCanvas.getBoundingClientRect();
      var previewW = rect.width || 1;
      var previewH = rect.height || 1;
      var ref = state.originalImage;
      var refW = ref ? (state.rotation % 180 !== 0 ? ref.naturalHeight : ref.naturalWidth) : 1024;
      var refH = ref ? (state.rotation % 180 !== 0 ? ref.naturalWidth : ref.naturalHeight) : 1024;
      var zoom = (state.cropZoom || 100) / 100;
      // 1 preview-px = (refW / previewW) ref-px, /zoom for finer control when zoomed in.
      var dx = (e.clientX - _mobilePanStartX) * (refW / previewW) / zoom;
      var dy = (e.clientY - _mobilePanStartY) * (refH / previewH) / zoom;
      // Negative because dragging right pulls the image right (window content moves left in REF space).
      state.panX = _mobilePanStartPanX - dx;
      state.panY = _mobilePanStartPanY - dy;
      // renderCanvas() ends with refreshLivePreview() so the visible canvas updates.
      if (typeof renderCanvas === "function") renderCanvas();
    }
    function _mobilePanUp(e) {
      if (!_mobilePanDragging) return;
      _mobilePanDragging = false;
      if (_mobilePanCanvas) _mobilePanCanvas.style.cursor = "";
      _mobilePanCanvas = null;
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_e) {}
    }
    // Attach to the preview pane (delegated; survives canvas re-creation
    // in selectProduct since the pane itself isn't replaced).
    // ── Config-section collapse toggle + product-section CTA ─────
    // Step 1 starts collapsed (.section-collapsed in the HTML) because
    // most users get into the editor via a vibe-card preset that
    // already fills time + wavelength. The toggle in step 1's header
    // expands/collapses the body; the "Customize time & wavelength"
    // CTA in step 2's header scrolls back up + expands step 1 for
    // users who want to fine-tune.
    (function _wireConfigSectionToggle() {
      var section = document.getElementById("configSection");
      var toggle = document.getElementById("configSectionToggle");
      if (!section || !toggle) return;
      toggle.addEventListener("click", function () {
        // STRESS-008: prior implementation read the post-toggle class
        // state into a variable named `nowExpanded` (which actually
        // meant "now COLLAPSED") and inverted it for aria-expanded.
        // The naming was confusing and the friction agent reported
        // the class state and the visible content getting out of sync.
        // Rewrite as explicit "was-state → set new-state" so the
        // intent is unambiguous and the order of mutations is fixed.
        var wasCollapsed = section.classList.contains("section-collapsed");
        section.classList.toggle("section-collapsed", !wasCollapsed);
        // After the toggle: if it WAS collapsed, it's now expanded.
        toggle.setAttribute("aria-expanded", wasCollapsed ? "true" : "false");
      });
    })();
    // _wireCustomizeFromProducts removed in commit 4 of the
    // product-first refactor — the "Customize time & wavelength →"
    // CTA in the product section header was wired here, but in the
    // new flow the customize panel is co-located with the vibe grid
    // (both live on step "image"), so the cross-section back-link no
    // longer applies. See /Users/gilly/.claude/plans/quirky-munching-orbit.md.

    (function _attachMobilePanListeners() {
      var pane = document.getElementById("selectedProductPreview");
      if (!pane) return;
      pane.addEventListener("pointerdown", _mobilePanDown);
      pane.addEventListener("pointermove", _mobilePanMove);
      pane.addEventListener("pointerup", _mobilePanUp);
      pane.addEventListener("pointercancel", _mobilePanUp);
      pane.addEventListener("pointerleave", _mobilePanUp);
    })();

    // ── Crop mode ────────────────────────────────────────────────
    var cropDragging = false;

    // syncCropRatioUI is kept as a no-op for compatibility with several call
    // sites that expect to nudge the crop-ratio preset buttons. Those buttons
    // (`.crop-ratio-btn` / `#cropControls` / `#cropProductBtn` / `#cancelCrop`)
    // were removed from index.html when the crop flow collapsed into free-form
    // drag + the product aspect ratio is applied automatically. Leaving the
    // symbol defined avoids adding `if (typeof …)` guards at every call.
    function syncCropRatioUI() {}

    function exitCropMode() {
      state.cropping = false;
      cropOverlay.classList.add("hidden");
      solarCanvas.style.cursor = isPanToolActive() ? "grab" : "default";
      cropDragging = false;
    }

    function getCanvasCoords(e) {
      var rect = solarCanvas.getBoundingClientRect();
      var scaleX = solarCanvas.width / rect.width;
      var scaleY = solarCanvas.height / rect.height;
      var clientX, clientY;
      if (e.touches) {
        clientX = e.touches[0].clientX;
        clientY = e.touches[0].clientY;
      } else {
        clientX = e.clientX;
        clientY = e.clientY;
      }
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY
      };
    }

    function startCropDrag(e) {
      if (!state.cropping) return;
      e.preventDefault();
      cropDragging = true;
      state.cropStart = getCanvasCoords(e);
      state.cropEnd = state.cropStart;
    }

    function moveCropDrag(e) {
      if (!cropDragging) return;
      e.preventDefault();
      var coords = getCanvasCoords(e);
      state.cropEnd = coords;
      drawCropOverlay();
    }

    function endCropDrag() {
      cropDragging = false;
    }

    function drawCropOverlay() {
      if (!state.cropStart || !state.cropEnd) return;
      var rect = solarCanvas.getBoundingClientRect();
      var scaleX = rect.width / solarCanvas.width;
      var scaleY = rect.height / solarCanvas.height;
      var stageRect = imageStage.getBoundingClientRect();
      var canvasRect = solarCanvas.getBoundingClientRect();
      var offsetX = canvasRect.left - stageRect.left;
      var offsetY = canvasRect.top - stageRect.top;

      var x1 = Math.min(state.cropStart.x, state.cropEnd.x);
      var y1 = Math.min(state.cropStart.y, state.cropEnd.y);
      var w = Math.abs(state.cropEnd.x - state.cropStart.x);
      var h = Math.abs(state.cropEnd.y - state.cropStart.y);

      // Enforce ratio
      if (state.cropRatio !== "free") {
        var parts = state.cropRatio.split(":");
        var ratio = parseFloat(parts[0]) / parseFloat(parts[1]);
        h = w / ratio;
      }

      cropOverlay.classList.remove("hidden");
      cropOverlay.style.left = (offsetX + x1 * scaleX) + "px";
      cropOverlay.style.top = (offsetY + y1 * scaleY) + "px";
      cropOverlay.style.width = (w * scaleX) + "px";
      cropOverlay.style.height = (h * scaleY) + "px";
      // Circular overlay for round products — wall_clock and any user-
      // requested product tagged with printShape === "circle".
      var _selProd = state.selectedProduct ? PRODUCTS.find(function(p) { return p.id === state.selectedProduct; }) : null;
      if (state.selectedProduct === "wall_clock" || (_selProd && _selProd.printShape === "circle")) {
        cropOverlay.classList.add("circular");
      } else {
        cropOverlay.classList.remove("circular");
      }
    }

    if ($("#applyCrop")) $("#applyCrop").addEventListener("click", function() {
      exitCropMode();
    });

    /**
     * Crop a filter image using the same transforms and reference size as the main canvas.
     * Renders the source image scaled to cover the reference size (so JPG/Raw/RHEF align),
     * applies rotation/flip/pixel adjustments, and extracts the same crop region.
     */
    function _cropFilterImage(sourceImg, cropRect, callback) {
      var ref = state.originalImage;
      if (!ref) return callback(sourceImg);
      var refW = ref.naturalWidth;
      var refH = ref.naturalHeight;
      var rotated = (state.rotation % 180 !== 0);
      var cw = rotated ? refH : refW;
      var ch = rotated ? refW : refH;

      var sw = sourceImg.naturalWidth;
      var sh = sourceImg.naturalHeight;
      var scale = Math.max(cw / sw, ch / sh);
      var drawW = sw * scale;
      var drawH = sh * scale;

      var tmpCanvas = document.createElement("canvas");
      tmpCanvas.width = cw;
      tmpCanvas.height = ch;
      var tctx = tmpCanvas.getContext("2d");

      tctx.save();
      tctx.translate(cw / 2, ch / 2);
      tctx.rotate((state.rotation * Math.PI) / 180);
      tctx.scale(state.flipH ? -1 : 1, state.flipV ? -1 : 1);
      tctx.drawImage(sourceImg, -drawW / 2, -drawH / 2, drawW, drawH);
      tctx.restore();

      // Apply pixel adjustments (brightness, contrast, saturation, vignette, invert)
      var needsPixelWork = state.brightness !== 0 || state.contrast !== 0 ||
                           state.saturation !== 100 || state.inverted || state.vignette > 0 ||
                           (state.cropEdgeFeatherX || 0) > 0 || (state.cropEdgeFeatherY || 0) > 0 ||
                           (state.hue || 0) !== 0;
      if (needsPixelWork) {
        var imageData = tctx.getImageData(0, 0, cw, ch);
        var d = imageData.data;
        var br = state.brightness;
        var co = state.contrast / 100;
        var factor = (259 * (co * 255 + 255)) / (255 * (259 - co * 255));
        var sat = state.saturation / 100;
        var applyVignette = state.vignette > 0;
        var cx = cw / 2, cy = ch / 2;
        var maxR = Math.sqrt(cx * cx + cy * cy);
        var radiusFactor = 1.0 - (state.vignette / 100) * 0.9;
        var vigR = maxR * radiusFactor;
        var vigWidthFactor = state.vignetteWidth / 100;
        // Hue rotation — mirrors the main renderCanvas pixel pass so
        // _cropFilterImage produces the same colour treatment when it
        // re-bakes the JPG/Raw/RHEF/HQ-RHEF source onto the canvas.
        var hueDeg2 = state.hue || 0;
        var applyHue2 = (hueDeg2 % 360) !== 0;
        var hueCos2 = applyHue2 ? Math.cos(hueDeg2 * Math.PI / 180) : 1;
        var hueSin2 = applyHue2 ? Math.sin(hueDeg2 * Math.PI / 180) : 0;
        var hrr2 = 0.213 + 0.787 * hueCos2 - 0.213 * hueSin2;
        var hrg2 = 0.715 - 0.715 * hueCos2 - 0.715 * hueSin2;
        var hrb2 = 0.072 - 0.072 * hueCos2 + 0.928 * hueSin2;
        var hgr2 = 0.213 - 0.213 * hueCos2 + 0.143 * hueSin2;
        var hgg2 = 0.715 + 0.285 * hueCos2 + 0.140 * hueSin2;
        var hgb2 = 0.072 - 0.072 * hueCos2 - 0.283 * hueSin2;
        var hbr2 = 0.213 - 0.213 * hueCos2 - 0.787 * hueSin2;
        var hbg2 = 0.715 - 0.715 * hueCos2 + 0.715 * hueSin2;
        var hbb2 = 0.072 + 0.928 * hueCos2 + 0.072 * hueSin2;

        for (var i = 0; i < d.length; i += 4) {
          var r = d[i], g = d[i + 1], b = d[i + 2];
          if (state.inverted) { r = 255 - r; g = 255 - g; b = 255 - b; }
          r += br; g += br; b += br;
          r = factor * (r - 128) + 128;
          g = factor * (g - 128) + 128;
          b = factor * (b - 128) + 128;
          var gray = 0.2989 * r + 0.587 * g + 0.114 * b;
          r = gray + sat * (r - gray);
          g = gray + sat * (g - gray);
          b = gray + sat * (b - gray);
          if (applyHue2) {
            var hr2 = hrr2 * r + hrg2 * g + hrb2 * b;
            var hg2 = hgr2 * r + hgg2 * g + hgb2 * b;
            var hb2 = hbr2 * r + hbg2 * g + hbb2 * b;
            r = hr2; g = hg2; b = hb2;
          }
          if (applyVignette) {
            var px = (i / 4) % cw;
            var py = Math.floor((i / 4) / cw);
            var dx = px - cx, dy = py - cy;
            var dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > vigR) {
              var maxFade = maxR - vigR;
              var fadeLen = maxFade * vigWidthFactor;
              var t = fadeLen > 0.5 ? Math.min((dist - vigR) / fadeLen, 1.0) : 1.0;
              t = t * t * (3 - 2 * t);
              var fade = state.vignetteFade || "transparent";
              if (fade === "transparent") {
                d[i + 3] = d[i + 3] * (1 - t);
              } else if (fade === "black") {
                r = r * (1 - t);
                g = g * (1 - t);
                b = b * (1 - t);
              } else if (fade === "white") {
                r = r * (1 - t) + 255 * t;
                g = g * (1 - t) + 255 * t;
                b = b * (1 - t) + 255 * t;
              } else if (fade === "custom") {
                var hex = (state.vignetteFadeColor || "#000000").replace(/^#/, "");
                var fr = parseInt(hex.substr(0, 2), 16);
                var fg = parseInt(hex.substr(2, 2), 16);
                var fb = parseInt(hex.substr(4, 2), 16);
                r = r * (1 - t) + fr * t;
                g = g * (1 - t) + fg * t;
                b = b * (1 - t) + fb * t;
              } else if (fade === "mode") {
                var modeR = state._vignetteModeR !== undefined ? state._vignetteModeR : 0;
                var modeG = state._vignetteModeG !== undefined ? state._vignetteModeG : 0;
                var modeB = state._vignetteModeB !== undefined ? state._vignetteModeB : 0;
                r = r * (1 - t) + modeR * t;
                g = g * (1 - t) + modeG * t;
                b = b * (1 - t) + modeB * t;
              }
            }
          }
          d[i] = Math.max(0, Math.min(255, r));
          d[i + 1] = Math.max(0, Math.min(255, g));
          d[i + 2] = Math.max(0, Math.min(255, b));
        }
        tctx.putImageData(imageData, 0, 0);
      }

      // Extract crop region
      var croppedData = tctx.getImageData(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
      var cropCanvas = document.createElement("canvas");
      cropCanvas.width = cropRect.w;
      cropCanvas.height = cropRect.h;
      cropCanvas.getContext("2d").putImageData(croppedData, 0, 0);

      var croppedImg = new Image();
      croppedImg.onload = function() { callback(croppedImg); };
      croppedImg.src = cropCanvas.toDataURL("image/png");
    }

    // ── HQ cache (used by startHqFilterGeneration and the checkout flow) ─
    var hqCache = {}; // key: "date_wavelength" => { url, imageObj }

    // ── Products ─────────────────────────────────────────────────
    // ── Product mockup drawing ──────────────────────────────────




    // _fitPrintRectToAR moved to ./mockups.js with step 4 — it's used
    // only by drawProductMockup's per-product branches (canvas/metal/
    // acrylic/etc.) to size the printable rectangle to the editor's
    // effective aspect ratio.

    /**
     * Compute a center-crop source rect so the solar canvas fills a destination
     * area with the correct aspect ratio (no stretching, no letterboxing).
     * Returns { sx, sy, sw, sh } to pass as the source slice of drawImage().
     */
    function _cropSrcForDst(srcW, srcH, dstW, dstH) {
      var srcAR = srcW / srcH;
      var dstAR = dstW / dstH;
      var sx, sy, sw, sh;
      if (srcAR > dstAR) {
        // source is wider — crop sides
        sh = srcH;
        sw = srcH * dstAR;
        sx = (srcW - sw) / 2;
        sy = 0;
      } else {
        // source is taller — crop top/bottom
        sw = srcW;
        sh = srcW / dstAR;
        sx = 0;
        sy = (srcH - sh) / 2;
      }
      return { sx: sx, sy: sy, sw: sw, sh: sh };
    }


    // ── Variant aspect-ratio helpers ─────────────────────────────

    // Iterative Euclidean GCD — used to reduce placeholder pixel dimensions to a simple ratio
    function gcd(a, b) {
      a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b));
      while (b) { var t = b; b = a % b; a = t; }
      return a || 1;
    }

    /**
     * Extract a { w, h } aspect ratio from a Printify variant object.
     * Priority: parse "WxH" from title/size option  →  placeholders[front].width/height.
     * Title text is tried first because Printify's placeholder pixel counts are non-round
     * (e.g. 10950×3750 → 73:25) while the human-readable title gives the clean intended
     * ratio (e.g. "36 x 12" → 3:1).
     * Returns null when no ratio can be determined.
     * All returned ratios are GCD-reduced (e.g. 2000×2000 → 1:1, 11000×14000 → 11:14).
     */
    function parseVariantAspectRatio(variant) {
      if (!variant) return null;

      // 1. Parse "WxH" / "W x H" from title or the first option value (clean human ratios).
      // Some Printify variants use unicode prime / smart-quote characters in the title
      // (e.g. `10″ x 8″` for variant 82060) — strip those before the regex so the
      // dimensions can be matched. Without this we fall through to the pixel-placeholder
      // path, which gives ugly ratios like 21:17 for what's really a 10:8 → 5:4 print.
      var opts = variant.options || {};
      var txt = variant.title || opts.size || (Object.keys(opts).length ? opts[Object.keys(opts)[0]] : "") || "";
      txt = String(txt)
        .replace(/[″"\u201C\u201D]/g, "")  // double quotes (straight + prime + curly)
        .replace(/[\u2032'\u2018\u2019]/g, "")  // single quotes (straight + prime + curly)
        .replace(/\bin\b/gi, "")
        .trim();
      var m = txt.match(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
      if (m) {
        var ww = parseFloat(m[1]);
        var hh = parseFloat(m[2]);
        if (ww > 0 && hh > 0) {
          // Scale decimals up to integers before GCD (e.g. 8.5×11 → 850×1100 → 17:22)
          var scale = (ww % 1 || hh % 1) ? 100 : 1;
          var wi = Math.round(ww * scale);
          var hi = Math.round(hh * scale);
          var g2 = gcd(wi, hi);
          return { w: wi / g2, h: hi / g2 };
        }
      }

      // 2. Fall back to print-area placeholder pixel dimensions
      var phs = variant.placeholders || [];
      for (var i = 0; i < phs.length; i++) {
        var ph = phs[i];
        if (ph && (ph.position === "front" || phs.length === 1)) {
          var pw = ph.width  || ph.w;
          var ph2 = ph.height || ph.h;
          if (pw > 0 && ph2 > 0) {
            var g = gcd(pw, ph2);
            return { w: pw / g, h: ph2 / g };
          }
        }
      }

      return null;
    }

    /**
     * Return the effective aspect ratio for a product, preferring the variant-specific
     * ratio (populated once variants load) over the product's static default.
     */

    /**
     * Filter a variant list to only the sizes/colors specified in product.variantFilter.
     * Matching is case-insensitive and checks both options.size/options.color fields and
     * the variant title string, so it works regardless of how a given provider formats data.
     * If the filter yields 0 results (e.g. provider uses different naming), falls back to
     * returning all variants so the panel is never empty.
     */
    function filterVariantsForProduct(product, variants) {
      if (!product || !product.variantFilter || !variants || !variants.length) return variants || [];
      var f = product.variantFilter;
      var result = variants.filter(function(v) {
        var opts = v.options || {};
        // Collect all option values into a single lower-case string for flexible matching
        var optStr = Object.keys(opts).map(function(k) { return String(opts[k]); }).join(" ").toLowerCase();
        var titleStr = (v.title || "").toLowerCase();
        // Printify mixes straight quotes and double-primes for inches
        // ('9" x 11"' vs '11″ x 14″') — normalize so size tokens match both.
        var combined = (optStr + " " + titleStr).replace(/[″”]/g, '"');

        // Size check: must match one of the allowed sizes
        var sizeOk = !f.sizes || f.sizes.length === 0;
        if (!sizeOk) {
          sizeOk = f.sizes.some(function(s) {
            var sl = s.toLowerCase().replace(/[″”]/g, '"');
            // Use word-boundary-style check: the size must appear as a whole token
            // e.g. "xl" should match "xl" but not "2xl" or "xxl"
            return new RegExp("(?:^|[^a-z0-9])" + sl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:$|[^a-z0-9])", "i").test(combined);
          });
        }

        // Color check: must match one of the allowed colors
        var colorOk = !f.colors || f.colors.length === 0;
        if (!colorOk) {
          colorOk = f.colors.some(function(c) {
            return combined.indexOf(c.toLowerCase()) !== -1;
          });
        }

        return sizeOk && colorOk;
      });

      // Safety fallback: never return an empty list
      return result.length > 0 ? result : variants;
    }

    // ── Variant info panel ───────────────────────────────────────
    // variantCache & friends are declared earlier in the file now (see
    // the comment near _productPriceCache) — early bootstrap callers
    // need them before this point would otherwise run.

    /**
     * Fetch real per-variant cost data from the backend, which scans the
     * shop's existing Printify products to build a {variant_id: {cost, price}}
     * map (the catalog API doesn't expose costs). First call for a given
     * blueprint+provider is slow (~30-60s on a cold backend cache), but the
     * backend caches for 30 minutes and the frontend caches for the session.
     * Resolves to {} on failure so callers can degrade gracefully.
     */
    // localStorage TTL cache for variant pricing — keyed by the same
    // blueprintId_printProviderId key as variantPricingCache. Stops the
    // "From $X.XX placeholder for a minute, then real prices" friction
    // (persona-sweep finding). On modal open we read from localStorage
    // first, hydrate variantPricingCache and render with real prices
    // instantly; then we kick off the freshness check in the background
    // and overwrite if the upstream Printify pricing changed.
    // v2: invalidates v1 caches that may hold EMPTY pricing for products whose
    // per-variant costs are now filled by the backend reference-product
    // backfill (posters/canvas/acrylic etc. previously had no cost → uniform
    // "From $X"). Bumping forces one fresh fetch so existing sessions pick up
    // real per-size prices instead of waiting out the hourly freshness re-fetch.
    var _PRICING_CACHE_LS_KEY = "sunback.variantPricing.v2";
    var _PRICING_CACHE_TTL_MS = 24 * 3600 * 1000;  // 24h hard expiry
    // Skip the background freshness re-fetch if the cached entry is
    // newer than this. Without the throttle, every variant-modal open
    // fired a Printify pricing call — the persona-sweep deploy hit
    // this hard enough to OOM the 2 GB Render box during heavy
    // renders. 1 hour is short enough that real Printify price changes
    // propagate quickly, long enough that the box doesn't get hammered
    // by users repeatedly opening the picker.
    var _PRICING_FRESHNESS_THROTTLE_MS = 3600 * 1000;
    function _readPricingCacheLS() {
      try {
        var raw = localStorage.getItem(_PRICING_CACHE_LS_KEY);
        if (!raw) return {};
        var obj = JSON.parse(raw);
        if (!obj || typeof obj !== "object") return {};
        return obj;
      } catch (_e) { return {}; }
    }
    function _writePricingCacheLS(all) {
      try { localStorage.setItem(_PRICING_CACHE_LS_KEY, JSON.stringify(all)); }
      catch (_e) { /* quota — drop silently, in-memory cache still works */ }
    }
    function _hydratePricingFromLS(key) {
      // Read once, hydrate the in-memory cache if the entry is fresh.
      // Returns true when an entry was found.
      var all = _readPricingCacheLS();
      var entry = all && all[key];
      if (!entry || !entry._savedAt) return false;
      if ((Date.now() - entry._savedAt) > _PRICING_CACHE_TTL_MS) return false;
      if (entry.variants && typeof entry.variants === "object") {
        variantPricingCache[key] = entry.variants;
        return true;
      }
      return false;
    }
    function _persistPricingToLS(key, variants) {
      var all = _readPricingCacheLS();
      all[key] = { _savedAt: Date.now(), variants: variants };
      _writePricingCacheLS(all);
    }

    function loadVariantPricing(product) {
      var key = product.blueprintId + "_" + product.printProviderId;
      // Hot in-memory hit.
      if (variantPricingCache[key]) return Promise.resolve(variantPricingCache[key]);
      // Cold-start session: try the persistent cache before firing the
      // network call. Hydrating returns to the caller immediately AND
      // kicks off a background freshness re-fetch so we overwrite if
      // upstream prices changed (no user-visible wait either way).
      var hydrated = _hydratePricingFromLS(key);
      if (hydrated) {
        // Background freshness check — don't await; just overwrite on
        // success. Failures are silently ignored. Throttled to once
        // per hour per (blueprint, provider) so re-opening the modal
        // 10 times doesn't fire 10 Printify pricing calls.
        (function _bgFreshness() {
          if (variantPricingFetchInFlight[key]) return;
          try {
            var allLS = _readPricingCacheLS();
            var entryLS = allLS && allLS[key];
            if (entryLS && entryLS._savedAt &&
                (Date.now() - entryLS._savedAt) < _PRICING_FRESHNESS_THROTTLE_MS) {
              return;
            }
          } catch (_e) {}
          var freshP = fetchWithTimeout(
            API_BASE + "/api/printify/blueprints/" + product.blueprintId + "/providers/" + product.printProviderId + "/pricing",
            {}, 90000
          )
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) {
              var fresh = data && data.variants ? data.variants : null;
              if (!fresh) return;
              variantPricingCache[key] = fresh;
              _persistPricingToLS(key, fresh);
              // If the variant modal is currently open and showing this
              // product's prices, repaint so cached → fresh deltas
              // become visible without a re-open.
              try {
                var modalEl = document.getElementById("confirmSelectModal");
                if (modalEl && !modalEl.classList.contains("hidden")) {
                  if (typeof window.SolarArchive._refreshConfirmPricing === "function") {
                    window.SolarArchive._refreshConfirmPricing();
                  }
                }
              } catch (_e) {}
            })
            .catch(function () { /* swallow */ })
            .finally(function () { delete variantPricingFetchInFlight[key]; });
          variantPricingFetchInFlight[key] = freshP;
        })();
        return Promise.resolve(variantPricingCache[key]);
      }
      if (variantPricingFetchInFlight[key]) return variantPricingFetchInFlight[key];
      var p = fetchWithTimeout(
        API_BASE + "/api/printify/blueprints/" + product.blueprintId + "/providers/" + product.printProviderId + "/pricing",
        {}, 90000
      )
        .then(function(r) { return r.ok ? r.json() : { variants: {} }; })
        .then(function(data) {
          variantPricingCache[key] = data && data.variants ? data.variants : {};
          _persistPricingToLS(key, variantPricingCache[key]);
          delete variantPricingFetchInFlight[key];
          return variantPricingCache[key];
        })
        .catch(function() {
          variantPricingCache[key] = {};
          delete variantPricingFetchInFlight[key];
          return {};
        });
      variantPricingFetchInFlight[key] = p;
      return p;
    }

    function formatCents(cents) {
      if (cents == null) return null;
      return "$" + (cents / 100).toFixed(2);
    }

    /**
     * Reduce an aspect-ratio fraction with a "no awkward big primes" rule:
     * when either side is greater than 20 and odd, subtract 1 from it (making
     * it even), then GCD-reduce. Iterates until stable. The 20-cutoff lets
     * legitimate ratios like 11:16 stay readable instead of collapsing to
     * something less faithful.
     *   41:61 → 40:60 → 2:3
     *   22:33 → 22:32 → 11:16 (stops here under the new rule)
     *   23:7  → 22:7
     *   11:16 → 11:16 (unchanged — both ≤ 20)
     *   3319:3761 → 6:7
     */
    function simplifyAspectRatio(w, h) {
      w = Math.round(Math.max(0, w || 0));
      h = Math.round(Math.max(0, h || 0));
      if (!w || !h) return { w: w, h: h };
      for (var safety = 0; safety < 16; safety++) {
        var changed = false;
        if (w > 20 && (w % 2) === 1) { w -= 1; changed = true; }
        if (h > 20 && (h % 2) === 1) { h -= 1; changed = true; }
        var g = gcd(w, h);
        if (g > 1) { w = w / g; h = h / g; changed = true; }
        if (!changed) break;
      }
      return { w: w, h: h };
    }

    /**
     * Pull a print-area dimension (width and height in inches at 300 DPI) off
     * a variant's `placeholders` array. Printify's "front" placeholder defines
     * the printable region — dividing pixel dimensions by 300 gives a usable
     * physical size for the user. Returns null when no placeholders exist.
     */
    function getVariantPrintDims(variant) {
      if (!variant || !variant.placeholders || !variant.placeholders.length) return null;
      var ph = variant.placeholders.find(function(x) { return x && x.position === "front"; })
            || variant.placeholders[0];
      if (!ph || !ph.width || !ph.height) return null;
      // 300 DPI is Printify's standard print resolution.
      return {
        widthIn:  ph.width  / 300,
        heightIn: ph.height / 300,
      };
    }

    /**
     * Shared variant loader — returns a Promise<variants[]>.
     * If variants are already cached, resolves immediately.
     * If a fetch is already in progress for the same key, returns the same Promise (no double-fetch).
     * Also initialises selectedVariantByProduct / variantAspectRatioByProduct from the
     * product's default variantId on first load.
     */
    function loadVariants(product) {
      var key = product.blueprintId + "_" + product.printProviderId;
      if (variantCache[key]) return Promise.resolve(variantCache[key]);
      if (variantFetchInFlight[key]) return variantFetchInFlight[key];
      var p = fetchWithTimeout(
        API_BASE + "/api/printify/blueprints/" + product.blueprintId + "/providers/" + product.printProviderId + "/variants",
        {}, 30000
      )
        .then(function(r) {
          if (!r.ok) throw new Error("status " + r.status);
          return r.json();
        })
        .then(function(data) {
          var variants = data.variants || data;
          if (!Array.isArray(variants)) variants = [];
          variantCache[key] = variants;
          delete variantFetchInFlight[key];
          // Do not auto-select a variant; user must choose one so "Select this product" stays disabled until then
          // Per-card label sync: if the filtered variant list collapses
          // to exactly one option, the variant picker is just noise —
          // the card's button should read "Select this product" instead
          // of "Pick a variant". (User: "Change the button on these
          // products to say 'select this product' instead of 'select a
          // variant'.") Defer one tick so the card DOM exists.
          try {
            setTimeout(function () {
              var _filtered = filterVariantsForProduct(product, variants);
              if (!Array.isArray(_filtered) || _filtered.length !== 1) return;
              document.querySelectorAll('.product-card[data-product-id="' + product.id + '"] .product-select-btn').forEach(function (btn) {
                var lbl = btn.querySelector('.product-select-btn-label');
                if (lbl) lbl.textContent = "Select this product";
                btn.title = "Select this product";
              });
            }, 0);
          } catch (_e) {}
          return variants;
        })
        .catch(function(e) {
          delete variantFetchInFlight[key];
          throw e;
        });
      variantFetchInFlight[key] = p;
      return p;
    }

    // Toggle the variant pane below a card's Select button. If the pane is
    // currently collapsed, this opens it (and loads variants if we haven't
    // cached them yet). If it's open, this collapses it. Keeps the disclosure
    // button's chevron and aria-expanded in sync.
    function toggleVariantPane(product, card, btn) {
      var panel = card.querySelector(".variant-panel");
      if (!panel) return;
      var isOpen = !panel.classList.contains("hidden");
      if (isOpen) {
        panel.classList.add("hidden");
        _setButtonDisclosureState(btn, false);
        return;
      }
      _setButtonDisclosureState(btn, true);
      showVariantPanel(product, card);
    }

    function _setButtonDisclosureState(btn, open) {
      if (!btn) return;
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      var icon = btn.querySelector("i.fas");
      if (icon) {
        icon.classList.remove("fa-chevron-down");
        icon.classList.remove("fa-chevron-up");
        icon.classList.add(open ? "fa-chevron-up" : "fa-chevron-down");
      }
      var labelSpan = btn.querySelector(".product-select-btn-label");
      if (labelSpan) {
        labelSpan.textContent = open ? "Hide variants" : "Choose variant";
      }
    }

    function showVariantPanel(product, card) {
      // Hide all other variant panels and reset their buttons so only one is
      // open at a time (prevents a wall of expanded tiles).
      document.querySelectorAll(".product-card .variant-panel").forEach(function(vp) {
        if (vp.dataset.productId !== product.id) {
          vp.classList.add("hidden");
          var otherCard = vp.closest(".product-card");
          var otherBtn = otherCard ? otherCard.querySelector(".product-select-btn") : null;
          if (otherBtn) _setButtonDisclosureState(otherBtn, false);
        }
      });

      var panel = card.querySelector(".variant-panel");
      if (!panel) return;

      var cacheKey = product.blueprintId + "_" + product.printProviderId;

      // If already visible and fully rendered, leave it as-is
      if (!panel.classList.contains("hidden") && variantCache[cacheKey]) return;

      if (variantCache[cacheKey]) {
        renderVariantPanel(panel, product, filterVariantsForProduct(product, variantCache[cacheKey]));
        panel.classList.remove("hidden");
        return;
      }

      // Show loading spinner while fetch in progress
      panel.innerHTML = '<div class="variant-loading"><div class="spinner" style="width:16px;height:16px;"></div> Loading sizes &amp; colors…</div>';
      panel.classList.remove("hidden");

      loadVariants(product)
        .then(function(variants) {
          // Re-query DOM in case renderProducts() rebuilt the card while the fetch was in flight.
          // The card could live in either the main grid or the user-requests grid.
          var freshCard = document.querySelector('.product-card[data-product-id="' + product.id + '"]');
          var freshPanel = freshCard ? freshCard.querySelector(".variant-panel") : null;
          if (!freshPanel) return;
          freshPanel.classList.remove("hidden");
          renderVariantPanel(freshPanel, product, filterVariantsForProduct(product, variants));
        })
        .catch(function() {
          var freshCard2 = document.querySelector('.product-card[data-product-id="' + product.id + '"]');
          var freshPanel2 = freshCard2 ? freshCard2.querySelector(".variant-panel") : null;
          if (freshPanel2) freshPanel2.innerHTML = '<div class="variant-loading" style="color:var(--text-dim);">Could not load variants</div>';
        });
    }

    // ── Variant-colour palette helpers ────────────────────────
    // The palette + name→hex resolver + variant-colour extractor live
    // in ./colors.js, imported at the top of this file. Names dropped
    // the leading-underscore convention — the module boundary handles
    // privacy and `hexForColorName` reads better at call sites than
    // `hexForColorName`.

    function variantLabel(v) {
      var opts = v.options || {};
      var parts = [];
      Object.keys(opts).forEach(function(k) {
        var val = opts[k];
        if (val == null || val === "") return;
        var str = String(val).trim();
        // STRESS-017: normalise unicode primes (″, ′, “, ”, ‘, ’) to
        // straight ASCII quotes so the catalog labels are consistent.
        // Printify's catalog mixes both within the same product's size
        // list (8" x 11", 11″ x 14″, 18″ x 24″, 20" x 30") and the
        // friction agent flagged the inconsistency as copy noise.
        str = str
          .replace(/[″”“]/g, '"')   // ″ ” “ → "
          .replace(/[′’‘]/g, "'");  // ′ ’ ‘ → '
        // Wall clock variants split base color + hand color into two options.
        // The bare "Black" / "White" on the `hands` key is ambiguous next to
        // a "Black Base" / "White Base" / "Wooden Base" — beta tester asked
        // for "Black hands" / "White hands" so the two columns read clearly.
        if (k === "hands" && /^(black|white|gold|silver|rose\s*gold)$/i.test(str)) {
          str = str + " hands";
        }
        parts.push(str);
      });
      // STRESS-019: square-aspect size variants (e.g. "8" x 8"") were
      // missing the Horizontal/Vertical orientation chip the other
      // sizes carry, making the tile look truncated. Inject "Square"
      // when the size axis reveals an obviously-square spec and no
      // orientation token is already present.
      var assembled = parts.join(" / ");
      if (/(\d+(?:\.\d+)?)\s*[x×]\s*\1(?!\d)/i.test(assembled)
          && !/horizontal|vertical|landscape|portrait|square/i.test(assembled)) {
        assembled = assembled + " / Square";
      }
      return parts.length ? assembled : "Variant #" + v.id;
    }

    function getVariantPrice(product, variant) {
      if (!product || !product.sizePricing || !variant) return null;
      var byId = product.sizePricing[variant.id];
      if (byId != null) return byId;
      var byLabel = product.sizePricing[variantLabel(variant)];
      if (byLabel != null) return byLabel;
      return null;
    }

    /**
     * Customer-facing retail price for a variant, in display form ("$12.34").
     *
     * Sources, in priority order:
     *   1. Real Printify cost from variantPricingCache, anchored to the
     *      product's advertised checkoutPrice. The cheapest variant in the
     *      blueprint+provider bucket is pinned to checkoutPrice (so the
     *      advertised "From $X.XX" matches what shows up next to the
     *      cheapest tile), and every other variant scales by its cost
     *      differential. This is what makes per-variant prices actually
     *      vary in the UI — beta tester noted every variant in the picker
     *      showed the same number because we used to surface raw wholesale
     *      cost (often identical across colors).
     *   2. Manual product.sizePricing entries (used by stickers).
     *   3. The product-level "From $X.XX" string fallback.
     *
     * Returns null if nothing usable is available — callers render an
     * empty pill rather than a misleading number.
     */
    // Proportional-markup ladder (2026-08-08 repricing). MUST stay in
    // lockstep with _ladder_prices in api/printify_routes.py — the charged
    // price is recomputed server-side with the same rule, and charged must
    // equal displayed:
    //   mult    = max(1, anchor / minCost)
    //   flat    = max(0, anchor - minCost)
    //   raw     = max(cost * mult, cost + flat)
    //   price   = raw rounded UP to the next .99
    //   ladder  = distinct cost tiers ascending, forced >= $1.00 apart
    // Memoized per bucket+anchor; cleared implicitly on reload (pricing
    // cache itself only changes with a page-lifetime fetch).
    var _ladderCache = {};
    function _ceil99(cents) {
      var p = Math.floor(cents / 100) * 100 + 99;
      return p >= cents ? p : p + 100;
    }
    function _ladderFor(key, bucket, anchor) {
      var ck = key + "|" + anchor;
      if (_ladderCache[ck]) return _ladderCache[ck];
      var costs = [];
      for (var k in bucket) {
        if (bucket[k] && bucket[k].cost != null && costs.indexOf(bucket[k].cost) === -1) {
          costs.push(bucket[k].cost);
        }
      }
      costs.sort(function(a, b) { return a - b; });
      var out = {};
      if (!costs.length) { _ladderCache[ck] = out; return out; }
      var minCost = costs[0];
      var flat = Math.max(0, anchor - minCost);
      var mult = (anchor > 0 && minCost > 0) ? Math.max(1, anchor / minCost) : 1;
      var prev = null;
      for (var i = 0; i < costs.length; i++) {
        var c = costs[i];
        var raw = Math.max(Math.round(c * mult), c + flat);
        var p = _ceil99(raw);
        if (prev !== null && i > 0 && p < prev + 100) p = prev + 100;
        out[c] = p;
        prev = p;
      }
      _ladderCache[ck] = out;
      return out;
    }
    function priceForVariantDisplay(product, variant) {
      if (!product || !variant) return null;
      var key = product.blueprintId + "_" + product.printProviderId;
      var bucket = variantPricingCache[key];
      if (bucket && bucket[variant.id] && bucket[variant.id].cost != null) {
        var anchor = product.checkoutPrice != null ? product.checkoutPrice : 0;
        var ladder = _ladderFor(key, bucket, anchor);
        var price = ladder[bucket[variant.id].cost];
        if (price != null) return formatCents(price);
      }
      var manual = getVariantPrice(product, variant);
      if (manual) return manual;
      return product.price || null;
    }

    // ── Product-grid "From $X" — real price, not a guessed placeholder ──
    // Gilly (2026-07-15): the grid's price line used to be the hardcoded
    // product.price string from products.js the instant a card painted —
    // fine when it happens to match the real cheapest variant, misleading
    // the moment Printify's actual wholesale cost drifts past it. Cards now
    // show a loading spinner instead and swap in the real "From $X.XX"
    // once /blueprints/cheapest_costs resolves (one bulk call, reuses the
    // same warm pricing index the variant picker uses). Same anchor-vs-cost
    // formula as priceForVariantDisplay: real price = max(true cheapest
    // cost, advertised checkoutPrice) — matches the advertised number when
    // Printify's cost is under it, floors at true cost if Printify's price
    // rose above the advertised number (never silently sells below cost).
    // _productPriceCache/_cheapestCostsPromise are declared way up near
    // `productGrid` (not here) — renderProducts() has an early, fully
    // synchronous call site (the "eager-render pre-image" block, well
    // before this line textually) and `var x = {}` does NOT hoist its
    // assignment the way a hoisted `function` declaration does, so a
    // late var here left them `undefined` on that first real paint.
    function _productPriceSpinnerHtml() {
      return '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> <span class="sr-only">Loading price…</span>';
    }
    function _updateProductPriceDom(productId, html) {
      var el = productGrid.querySelector('.product-price[data-product-id="' + productId + '"]');
      if (el) el.innerHTML = html;
      var reqGrid = document.getElementById("userRequestsGrid");
      var reqEl = reqGrid && reqGrid.querySelector('.product-price[data-product-id="' + productId + '"]');
      if (reqEl) reqEl.innerHTML = html;
    }
    function _ensureRealPricesLoaded() {
      if (_cheapestCostsPromise) return _cheapestCostsPromise;
      _cheapestCostsPromise = fetchWithTimeout(API_BASE + "/api/printify/blueprints/cheapest_costs", {}, 30000)
        .then(function(r) { return r.json(); })
        .then(function(data) {
          var costs = (data && data.costs) || {};
          PRODUCTS.forEach(function(p) {
            var trueCost = costs[p.blueprintId];
            // Blueprint absent from the index (shop has never sold it) —
            // fall back to the advertised price rather than spinning forever.
            // _ceil99 so the card matches the picker's cheapest ladder price
            // when Printify's cost drifted above the advertised anchor.
            var cents = trueCost != null ? _ceil99(Math.max(trueCost, p.checkoutPrice || 0)) : p.checkoutPrice;
            var html = "From " + (formatCents(cents) || p.price);
            _productPriceCache[p.id] = html;
            _updateProductPriceDom(p.id, html);
          });
        })
        .catch(function() {
          // Network/backend failure — fall back to the advertised static
          // price for every card rather than leaving spinners stuck.
          PRODUCTS.forEach(function(p) {
            _productPriceCache[p.id] = p.price;
            _updateProductPriceDom(p.id, p.price);
          });
        });
      return _cheapestCostsPromise;
    }
    function productPriceGridHtml(product) {
      return _productPriceCache[product.id] || _productPriceSpinnerHtml();
    }

    /**
     * Stable sort variants by retail price ascending. The intent is grouping:
     * variants with similar features tend to share a price tier (e.g. all
     * S/M/L/XL t-shirts at $24.99, all 2XL at $27.55), so a price sort keeps
     * those tiers visually adjacent in the picker. Variants whose price we
     * can't resolve sink to the bottom rather than disrupting the order.
     * Original ordering is the secondary key so within a tier we still get
     * the catalog order Printify returned (color groups stay together).
     */
    function sortVariantsByPrice(product, variants) {
      var priceCents = function(v) {
        var key = product.blueprintId + "_" + product.printProviderId;
        var bucket = variantPricingCache[key];
        if (bucket && bucket[v.id] && bucket[v.id].cost != null) {
          var costs = [];
          for (var k in bucket) {
            if (bucket[k] && bucket[k].cost != null) costs.push(bucket[k].cost);
          }
          var minCost = costs.length ? Math.min.apply(null, costs) : bucket[v.id].cost;
          var anchor = product.checkoutPrice != null ? product.checkoutPrice : 0;
          return bucket[v.id].cost + Math.max(0, anchor - minCost);
        }
        return Number.POSITIVE_INFINITY;
      };
      // Capture original index up front so the secondary key is stable.
      var indexed = variants.map(function(v, i) { return { v: v, i: i, p: priceCents(v) }; });
      indexed.sort(function(a, b) {
        if (a.p !== b.p) return a.p - b.p;
        return a.i - b.i;
      });
      return indexed.map(function(x) { return x.v; });
    }

    function getSelectedVariantForProduct(productId) {
      var p = PRODUCTS.find(function(pr) { return pr.id === productId; });
      if (!p || !p.blueprintId || !p.printProviderId) return null;
      var key = p.blueprintId + "_" + p.printProviderId;
      var variants = variantCache[key];
      if (!variants || !variants.length) return null;
      var vid = state.selectedVariantByProduct[productId] != null ? state.selectedVariantByProduct[productId] : p.variantId;
      if (vid == null) vid = variants[0].id;
      return variants.find(function(v) { return v.id === vid; }) || variants[0] || null;
    }

    function updatePreviewVariantSelector(product) {
      // The inline variant dropdown was removed from the preview pane
      // (duplicated the "Change variant" nav button which opens the
      // full modal). The wrap element is kept hidden in the HTML and
      // we early-return here so nothing un-hides it. Preserved as a
      // function so legacy callers (selectProductCard etc.) still
      // resolve the symbol — just a no-op now.
      var wrap = document.getElementById("previewVariantWrap");
      if (wrap && !wrap.classList.contains("hidden")) wrap.classList.add("hidden");
      return;
      // (Old dropdown population path retained below as dead code
      //  for reference but unreachable. Safe to delete later.)
    }
    // eslint-disable-next-line no-unused-vars
    function _legacy_updatePreviewVariantSelector(product) {
      var wrap = document.getElementById("previewVariantWrap");
      var select = document.getElementById("previewVariantSelect");
      var note = document.getElementById("previewVariantClockNote");
      if (!wrap || !select) return;
      if (!product) {
        wrap.classList.add("hidden");
        return;
      }
      var cacheKey = product.blueprintId + "_" + product.printProviderId;

      function fillSelect(variants) {
        select.innerHTML = "";
        variants.forEach(function(v) {
          var opt = document.createElement("option");
          opt.value = v.id;
          var price = priceForVariantDisplay(product, v);
          opt.textContent = variantLabel(v) + (price ? " — " + price : "");
          select.appendChild(opt);
        });
        var currentId = state.selectedVariantByProduct[product.id] != null ? state.selectedVariantByProduct[product.id] : product.variantId;
        if (currentId == null && variants.length) currentId = variants[0].id;
        select.value = currentId != null ? String(currentId) : (variants[0] ? String(variants[0].id) : "");
        wrap.classList.remove("hidden");
        if (note) note.classList.toggle("hidden", !_isWallClock(product.id));
      }

      if (variantCache[cacheKey]) {
        fillSelect(sortVariantsByPrice(product, filterVariantsForProduct(product, variantCache[cacheKey])));
        return;
      }
      select.innerHTML = "<option value=''>Loading…</option>";
      select.value = "";
      wrap.classList.remove("hidden");
      if (note) note.classList.add("hidden");
      // Use shared loadVariants() so this never double-fetches with showVariantPanel
      loadVariants(product)
        .then(function(variants) {
          fillSelect(sortVariantsByPrice(product, filterVariantsForProduct(product, variants)));
          if (state.selectedProduct === product.id) {
            var effectiveAR = getEffectiveAspectRatio(product);
            if (effectiveAR && effectiveAR.w && effectiveAR.h) {
              state.cropRatio = effectiveAR.w + ":" + effectiveAR.h;
              syncCropRatioUI();
            }
            if (typeof renderCanvas === "function") renderCanvas();
          }
        })
        .catch(function() {
          select.innerHTML = "<option value=''>Could not load variants</option>";
        });
    }

    // ── Dual-panel layout toggle helpers ──────────────────────────
    // Show the "Same both sides / Spans across" radio for any product
    // flagged dualPanel: true. The toggle drives state.dualPanelMode-
    // ByProduct, and changing it re-renders the canvas (so the user
    // sees the new aspect immediately) and refreshes the preview.
    function updatePreviewLayoutToggle(product) {
      var wrap = document.getElementById("previewLayoutWrap");
      if (!wrap) return;
      if (!product || !product.dualPanel) {
        wrap.classList.add("hidden");
        return;
      }
      wrap.classList.remove("hidden");
      var mode = state.dualPanelModeByProduct[product.id] || "match";
      var radios = wrap.querySelectorAll('input[name="dualPanelMode"]');
      for (var i = 0; i < radios.length; i++) {
        radios[i].checked = (radios[i].value === mode);
      }
    }

    (function() {
      var wrap = document.getElementById("previewLayoutWrap");
      if (!wrap) return;
      wrap.addEventListener("change", function(e) {
        if (!e.target || e.target.name !== "dualPanelMode") return;
        var pid = state.selectedProduct;
        if (!pid) return;
        var newMode = (e.target.value === "span") ? "span" : "match";
        state.dualPanelModeByProduct[pid] = newMode;
        // Switching aspect → reset crop to 100% so the design re-fits
        // the new shape rather than carrying a stale zoom from the
        // previous mode.
        state.cropZoom = 100;
        var cs = $("#cropSlider"), cv = $("#cropVal");
        if (cs) { cs.value = 100; }
        if (cv) { cv.textContent = "100%"; }
        // Clear any cached single-product mockup so the next "Generate
        // real mockup" reflects the new layout.
        if (state.mockups && state.mockups[pid]) delete state.mockups[pid];
        if (state.mockupsRaw && state.mockupsRaw[pid]) delete state.mockupsRaw[pid];
        if (state.mockupsFiltered && state.mockupsFiltered[pid]) delete state.mockupsFiltered[pid];
        state.uploadedPrintifyId = null;
        state.uploadedPrintifyIdRaw = null;
        state.uploadedPrintifyIdFiltered = null;
        if (typeof renderCanvas === "function") renderCanvas();
        if (typeof refreshLivePreview === "function") refreshLivePreview();
        if (typeof updatePreviewPaneMockupState === "function") updatePreviewPaneMockupState();
        if (typeof scheduleMockupRefresh === "function") scheduleMockupRefresh();
      });
    })();

    (function() {
      var previewVariantSelectEl = document.getElementById("previewVariantSelect");
      if (!previewVariantSelectEl) return;
      previewVariantSelectEl.addEventListener("change", function() {
        var productId = state.selectedProduct;
        if (!productId) return;
        var product = PRODUCTS.find(function(p) { return p.id === productId; });
        if (!product) return;
        var vid = parseInt(previewVariantSelectEl.value, 10);
        if (isNaN(vid)) return;
        state.selectedVariantByProduct[productId] = vid;
        var key = product.blueprintId + "_" + product.printProviderId;
        var variants = variantCache[key];
        var variant = variants && variants.find(function(v) { return v.id === vid; });
        if (variant) {
          var parsed = parseVariantAspectRatio(variant);
          if (parsed) state.variantAspectRatioByProduct[productId] = parsed;
          else delete state.variantAspectRatioByProduct[productId];
        }
        refreshLivePreview();
        // Do NOT call renderProducts() here — it destroys all variant panels
        if (typeof updateSelectedProductPreview === "function") updateSelectedProductPreview(product);
        syncCropRatioUI();
        if (typeof renderCanvas === "function") renderCanvas();
        // Also refresh the in-card variant panel so its confirmed highlight matches
        var selCard = productGrid && productGrid.querySelector('.product-card[data-product-id="' + productId + '"]');
        if (selCard) {
          var inCardPanel = selCard.querySelector(".variant-panel");
          var cacheKey2 = product.blueprintId + "_" + product.printProviderId;
          if (inCardPanel && variantCache[cacheKey2]) {
            renderVariantPanel(inCardPanel, product, filterVariantsForProduct(product, variantCache[cacheKey2]));
          }
          // Enable "Select this product" on the card now that variant is set from preview dropdown
          var selectBtn = selCard.querySelector(".product-select-btn");
          if (selectBtn && state.selectedVariantByProduct[productId] != null) {
            selectBtn.disabled = false;
            selectBtn.innerHTML = '<i class="fas fa-chevron-down"></i> Select this product';
          }
        }
      });
    })();

    function renderVariantPanel(panel, product, variants) {
      if (!variants.length) {
        panel.innerHTML = '<div class="variant-loading" style="color:var(--text-dim);">No variant info available</div>';
        return;
      }

      // Kick off the pricing fetch (no-op if already cached) and re-render
      // when it lands. Without this, the inline panel only had access to
      // sizePricing — which is set on stickers only — so every other product
      // showed empty price pills until the user opened the modal.
      var pricingKey = product.blueprintId + "_" + product.printProviderId;
      if (!variantPricingCache[pricingKey]) {
        loadVariantPricing(product).then(function() {
          if (panel.isConnected) renderVariantPanel(panel, product, variants);
        });
      }

      // Sort by price so feature groups (size tiers, finish levels) stay
      // adjacent regardless of the order Printify's catalog returns them in.
      variants = sortVariantsByPrice(product, variants);

      var selectedId = state.selectedVariantByProduct[product.id];
      var selectedVariant = selectedId ? variants.find(function(v) { return v.id === selectedId; }) : null;

      var html = '<div class="variant-summary">';
      html += '<span class="variant-count">' + variants.length + ' variant' + (variants.length === 1 ? '' : 's') + '</span>';
      if (selectedVariant) {
        var selPrice = priceForVariantDisplay(product, selectedVariant);
        html += '<div class="variant-selected-msg">Selected: ' + variantLabel(selectedVariant) + (selPrice ? " \u2014 " + selPrice : "") + '</div>';
      }
      // The inline pane is read-only — variants are listed for browsing only,
      // and selection happens through the "Pick a variant" modal so users
      // always go through the same single-step picker. Each row is just
      // label + price, with a "✓ Selected" pill on the active row.
      //
      // Collapse-by-default when the list is long (T-shirts have ~200+
      // colour×size variants and the wall of rows was overwhelming per
      // the friction audit). Show ~8 rows + a "Show all X" expander.
      // Selected variant + its 2-3 neighbours are always visible.
      var COLLAPSED_ROWS = 8;
      var collapsedNeedsExpander = variants.length > COLLAPSED_ROWS + 2;
      // Build the row HTML for ONE variant — used in the visible-by-default
      // and "rest" buckets below.
      var _row = function (v) {
        var isConfirmed = (selectedId === v.id);
        var rowClass = "variant-row" + (isConfirmed ? " confirmed" : "");
        var label = variantLabel(v);
        var price = priceForVariantDisplay(product, v);
        // Tooltip (title attr) shows the full, un-truncated "Color / Size"
        // label plus the price. The visible label is often truncated with
        // ellipsis on narrow columns (beta reported variants like "Athletic
        // Heather / XL Long T" getting cut) — the hover text is the escape
        // hatch for confirming exactly which variant this is.
        var tooltipText = label + (price ? " — " + price : "");
        var tooltipAttr = ' title="' + escapeHtmlSimple(tooltipText) + '"';
        return (
          '<div class="' + rowClass + '" data-variant-id="' + v.id + '"' + tooltipAttr + '>' +
            '<span class="variant-row-label"' + tooltipAttr + '>' + label + '</span>' +
            (price ? '<span class="variant-price">' + price + '</span>' : '<span class="variant-price variant-price-empty"></span>') +
            (isConfirmed ? '<span class="variant-row-badge"><i class="fas fa-check"></i> Selected</span>' : '') +
          '</div>'
        );
      };
      // Visible-by-default slice: prefer to include the selected row even
      // if it'd sort below the cut-off, so the "Selected:" header line is
      // backed up by a visible row.
      var selIdx = selectedVariant ? variants.indexOf(selectedVariant) : -1;
      var visibleSet = {};
      var visibleOrder = [];
      var _addVisible = function (idx) {
        if (idx < 0 || idx >= variants.length || visibleSet[idx]) return;
        visibleSet[idx] = true; visibleOrder.push(idx);
      };
      for (var _vi = 0; _vi < Math.min(COLLAPSED_ROWS, variants.length); _vi++) _addVisible(_vi);
      if (selIdx >= 0) {
        // Selected row + immediate neighbours, so the active row never sits
        // hidden behind the expander.
        _addVisible(selIdx - 1); _addVisible(selIdx); _addVisible(selIdx + 1);
      }
      visibleOrder.sort(function (a, b) { return a - b; });
      html += '<div class="variant-list variant-list-readonly">';
      visibleOrder.forEach(function (idx) { html += _row(variants[idx]); });
      if (collapsedNeedsExpander) {
        var restCount = variants.length - visibleOrder.length;
        html += '<div class="variant-list-rest hidden" data-variant-rest>';
        variants.forEach(function (v, idx) {
          if (!visibleSet[idx]) html += _row(v);
        });
        html += '</div>';
        html += '<button type="button" class="variant-list-expander" data-variant-expander ' +
                'aria-expanded="false">Show all ' + variants.length + ' variants ' +
                '<span class="variant-list-rest-count">(+' + restCount + ')</span></button>';
      }
      html += '</div>';
      if (product.id === "wall_clock") {
        html += '<p class="variant-clock-note">Some options differ by hand color (white vs black).</p>';
      }
      html += '<p class="variant-pick-hint">Use <strong>Choose variant</strong> above to change.</p>';
      html += '</div>';
      panel.innerHTML = html;

      // Drop any prior click/keydown delegates — the read-only pane has no
      // interactive controls EXCEPT the "Show all variants" expander
      // (wired below), so we want to start clean each render.
      if (panel._variantClickDelegate) {
        panel.removeEventListener("click", panel._variantClickDelegate);
        panel._variantClickDelegate = null;
      }
      if (panel._variantKeyDelegate) {
        panel.removeEventListener("keydown", panel._variantKeyDelegate);
        panel._variantKeyDelegate = null;
      }
      // Wire the expander button if present (variants > COLLAPSED_ROWS + 2).
      var _expander = panel.querySelector("[data-variant-expander]");
      var _rest = panel.querySelector("[data-variant-rest]");
      if (_expander && _rest) {
        panel._variantClickDelegate = function (e) {
          if (!e.target.closest("[data-variant-expander]")) return;
          var expanded = !_rest.classList.toggle("hidden");
          _expander.setAttribute("aria-expanded", expanded ? "true" : "false");
          _expander.firstChild.textContent = expanded
            ? "Hide variants "
            : "Show all " + variants.length + " variants ";
        };
        panel.addEventListener("click", panel._variantClickDelegate);
      }
    }

    // ── Product popularity stats ────────────────────────────────────
    // The counter machinery moved to ./stats.js. Wire its runtime deps
    // now and fire the bootstrap fetch — initStats() calls
    // loadProductStats internally. Notes on the deps:
    // - API_BASE: assigned at the top of this file via an IIFE, so
    //   it's a real value here.
    // - BETA_MODE: var-hoisted, assigned `false` ~1700 lines below.
    //   Snapshotting `undefined` here is equivalent — stats.js uses
    //   the value in a falsy check, and BETA_MODE never reassigns
    //   to anything truthy at runtime in this build.
    // - showToast / renderProducts: function declarations (hoisted),
    //   so the names resolve to live function references right now.
    initStats({
      API_BASE: API_BASE,
      BETA_MODE: BETA_MODE,
      showToast: showToast,
      renderProducts: renderProducts,
    });

    function renderProducts() {
      _ensureRealPricesLoaded();  // idempotent; no-op after the first call resolves
      productGrid.innerHTML = "";
      // Loading skeleton: when this is the FIRST render after page load
      // and the defaultMockupManifest hasn't resolved yet, the cards
      // would otherwise show with empty preview boxes for ~300-800ms.
      // Friction audit + product-first refactor: paint a "mockups
      // loading…" hint on the grid container so cold-load feels
      // intentional. The hint clears on the second render (when the
      // manifest is in memory).
      // Not gated on isDefaultActive: the manifest now drives every card, so
      // "still loading" is true on any cold render that lacks it, not just on
      // the pristine landing.
      var _coldNoManifest = !defaultMockupManifest ||
                            Object.keys(defaultMockupManifest || {}).length === 0;
      productGrid.classList.toggle("is-loading-mockups", _coldNoManifest);
      // The user-requested grid lives below the main grid, hidden unless the
      // session has at least one requested product. Requested products render
      // with the same machinery but route to a different container so they're
      // visually grouped and labeled as "Requested".
      var userRequestsGrid = document.getElementById("userRequestsGrid");
      var userRequestsSection = document.getElementById("userRequestsSection");
      if (userRequestsGrid) userRequestsGrid.innerHTML = "";
      var hasUserRequested = false;
      // Curated top row + category groups (Gilly, 2026-08-08): the flat
      // popularity grid had grown to 35 cards / ~8,900px. Cards render
      // through the same machinery; only the append target changes.
      productGrid.classList.add("product-grid-grouped");
      var _groupEls = {};
      function _mkGroup(key, label) {
        var wrap = document.createElement("div");
        wrap.className = "product-group";
        wrap.dataset.group = key;
        // stable anchor so the 3D gallery can deep-link to a category section
        // (e.g. #cat-drink); "_featured" → "cat-featured"
        wrap.id = "cat-" + (key === "_featured" ? "featured" : key);
        var h = document.createElement("h3");
        h.className = "product-group-header";
        h.textContent = label;
        var inner = document.createElement("div");
        inner.className = "product-grid product-grid-inner";
        wrap.appendChild(h);
        wrap.appendChild(inner);
        productGrid.appendChild(wrap);
        _groupEls[key] = { wrap: wrap, inner: inner };
      }
      _mkGroup("_featured", "Most popular");
      PRODUCT_CATEGORY_ORDER.forEach(function (c) { _mkGroup(c.key, c.label); });

      // Category table of contents. The picker is a long page of nine groups,
      // and until now the only way to reach "Drinkware" was to scroll past
      // everything before it — the categories existed as anchors for the 3D
      // gallery deep-links but were invisible to anyone browsing normally.
      // Built from the same list that builds the groups, so it can never drift
      // out of sync with them.
      function _buildCategoryToc() {
        var existing = document.getElementById("productToc");
        if (existing) existing.remove();
        var toc = document.createElement("nav");
        toc.id = "productToc";
        toc.className = "product-toc";
        toc.setAttribute("aria-label", "Product categories");
        var entries = [{ key: "_featured", label: "Most popular" }]
          .concat(PRODUCT_CATEGORY_ORDER);
        entries.forEach(function (c) {
          var id = "cat-" + (c.key === "_featured" ? "featured" : c.key);
          var target = document.getElementById(id);
          // Skip groups that ended up empty so the TOC never offers a dead end.
          if (!target || !target.querySelector(".product-card")) return;
          var a = document.createElement("a");
          a.className = "product-toc-link";
          a.href = "#" + id;
          a.textContent = c.label;
          a.addEventListener("click", function (e) {
            e.preventDefault();
            // Routed through _scrollToEl so it uses Lenis when Lenis owns the
            // scroll; a raw anchor jump would fight it.
            _scrollToEl(document.getElementById(id), "start");
          });
          toc.appendChild(a);
        });
        if (toc.children.length > 1) productGrid.parentNode.insertBefore(toc, productGrid);
      }
      var _lastGroupKey = PRODUCT_CATEGORY_ORDER[PRODUCT_CATEGORY_ORDER.length - 1].key;
      function _targetGridFor(p) {
        if (FEATURED_PRODUCT_IDS.indexOf(p.id) !== -1) return _groupEls._featured.inner;
        var g = _groupEls[p.category] || _groupEls[_lastGroupKey];
        return g.inner;
      }
      // Iterate in popularity order (buys, then non-converting clicks) so
      // the grid surfaces the most-wanted products first. Per-product
      // routing to the user-requested grid below is unchanged.
      productsByPopularity().forEach(function(p) {
        // Hidden siblings (e.g. the black mug, reached via the merged
        // mug card's colour chooser) never render as their own card.
        if (p._hiddenFromGrid) return;
        var card = document.createElement("div");
        // "Has a real mockup" — either generated this session OR the
        // Phase B disk-cached photorealistic mockup for the default
        // landing image. Beta-tester crew filed: every product card
        // carried a permanent "◌ Generating…" spinner because the
        // hasMockup check only looked at state.mockups[pid] and not
        // at the manifest-served defaults; the spinner thus never
        // cleared on a fresh load.
        // Split the "has a real mockup" check by source so the
        // slideshow path below can read `state.mockups[p.id].images`
        // safely without nullchecking on every reference. The
        // Phase B default-manifest variant carries a single URL,
        // not an images[] array, so it gets a simpler render path.
        var hasGeneratedMockup = state.mockups[p.id] && state.mockups[p.id].images && state.mockups[p.id].images.length > 0;
        // Pre-rendered Printify photo, if we have one for this product.
        // Deliberately NOT gated on state.isDefaultActive any more: under the
        // image-first funnel the user always picks a Sun before reaching this
        // grid, and picking one clears that latch, so the gate could never be
        // true here and every card fell to the canvas approximation. The grid
        // is a PRODUCT chooser; a real photo of the product (each showing a
        // different archive Sun) beats a rough canvas of the right Sun. Their
        // own Sun appears in the size modal and the editor.
        // Sliced by the CURRENT wavelength + raw/RHEF version (nested
        // {wl:{filter:{pid}}} manifest, 2026-08-15) so the card matches what
        // the visitor chose; falls back to the legacy flat manifest, then to
        // the canvas approximation below when the cell isn't warmed yet.
        var defEntry = defaultMockupEntry(state.wavelength, state.editorFilter, p.id);
        var hasDefaultMockup = !!(defEntry && defEntry.url);
        var hasMockup = hasGeneratedMockup || hasDefaultMockup;
        // Ready state used to show a green dot ("Printify mockup ready"),
        // an internal QA signal with no customer meaning; dropped.
        // The orange "generating" dot stays; that one IS useful feedback.
        var statusDot = (!hasMockup && state.originalImage)
          ? '<span style="color:#ff9800;font-size:10px;" title="Generating…">◌</span> '
          : '';

        // The button is now a disclosure toggle: clicking it expands the
        // variant pane below. Each variant inside the pane carries its own
        // Select button — that's where the real commit happens. So this
        // button is always enabled once we have an image + blueprint, with
        // no "choose a variant first" gate.
        // Product-first refactor: the user picks a product BEFORE an
        // image is loaded \u2014 state.originalImage is null at this step
        // by design. So canSelect no longer requires an image; it just
        // requires the product to have a Printify blueprint resolved.
        // Variant pick \u2192 step "image" \u2192 image loads \u2192 step "editor"
        // handles the rest of the pipeline.
        var canSelect = !!p.blueprintId && !!p.printProviderId;
        var selectLabel = !p.blueprintId
          ? '<i class="fas fa-spinner fa-spin"></i> Resolving\u2026'
          : '<i class="fas fa-arrow-right"></i> <span class="product-select-btn-label">Choose variant</span>';

        card.className = "product-card";
        card.dataset.productId = p.id;
        // a11y (launch audit §6.3): the card is a plain container, NOT a
        // role=button — wrapping the real <button> below in a focusable
        // role=button was axe "nested-interactive" ×24 (double focus stops,
        // button-inside-button announcements). Mouse click-anywhere still
        // works via the grid's delegated click handler; keyboard users get
        // the one real button, whose Enter/Space the grid keydown handler
        // routes to the same picker.
        // Card layout: preview → info text → action button → collapsible variant pane.
        // The variant pane lives BELOW the button so clicking the button reads as
        // "expand this to see variants." Each variant row carries its own
        // Select button so the pane is the real point of decision; the outer
        // button is a disclosure toggle, not a commit.
        card.innerHTML =
          '<div class="product-preview"><span class="product-icon"><i class="fas ' + p.icon + '"></i></span></div>' +
          '<div class="product-info">' +
            '<div class="product-name">' + statusDot + escapeHtml(p.name) + "</div>" +
            '<div class="product-desc">' + p.desc + "</div>" +
            '<div class="product-price" data-product-id="' + p.id + '">' + productPriceGridHtml(p) + "</div>" +
            '<button class="product-buy-btn product-select-btn" data-product-id="' + p.id + '" aria-expanded="false"' +
              // Named per product: 30+ identical "Choose variant" buttons
              // are indistinguishable to a screen-reader user tabbing the
              // grid (2026-08-10 cart QA).
              ' aria-label="Choose variant for ' + escapeHtmlSimple(p.name) + '"' +
              (canSelect ? '' : ' disabled') + '>' + selectLabel + '</button>' +
            '<div class="variant-panel hidden" data-product-id="' + p.id + '"></div>' +
          "</div>";

        // Persist the product-type icon as a tiny upper-left badge after the
        // mockup loads — beta testers asked for an at-a-glance indicator so
        // they can scan the grid by product type without reading names. The
        // same fa-icon that shows pre-load stays visible as a corner glyph.
        function _addIconBadge(parentEl, iconClass) {
          var badge = document.createElement("span");
          badge.className = "product-icon-badge";
          badge.innerHTML = '<i class="fas ' + iconClass + '"></i>';
          badge.setAttribute("aria-hidden", "true");
          parentEl.appendChild(badge);
        }

        // Show real Printify mockup if available, else draw canvas mockup
        if (hasGeneratedMockup) {
          // Multi-image slideshow path — Printify returns several
          // per-variant photos when the user generates a real mockup
          // for THIS product (or when 25-product warm pre-populated
          // state.mockups via _autoGenerateMockups). Branches for
          // counter, prev/next buttons, etc.
          var mockImages = state.mockups[p.id].images;
          var cardSlideIdx = state.mockupSlideIndex[p.id] || 0;
          if (cardSlideIdx >= mockImages.length) cardSlideIdx = 0;
          var curMockImg = mockImages[cardSlideIdx];

          var previewEl = card.querySelector(".product-preview");
          previewEl.innerHTML = "";

          var img = document.createElement("img");
          img.className = "mockup-img";
          img.src = curMockImg.src;
          img.alt = p.name + " mockup";
          img.loading = "lazy";
          previewEl.appendChild(img);

          if (mockImages.length > 1) {
            var ctrBadge = document.createElement("div");
            ctrBadge.className = "card-slide-counter";
            ctrBadge.textContent = (cardSlideIdx + 1) + "/" + mockImages.length;
            previewEl.appendChild(ctrBadge);

            // Translucent "loading next mockup" overlay — Printify's CDN can
            // take a couple seconds to serve a fresh mockup, so without this
            // the UI shows the stale image during the fetch, making the nav
            // feel broken. Shown on nav-click, hidden on img load/error.
            var slideLoader = document.createElement("div");
            slideLoader.className = "card-slide-loader hidden";
            slideLoader.innerHTML = '<span class="card-slide-spinner"></span>';
            previewEl.appendChild(slideLoader);

            (function(pid, imgs, imgEl, badge, loader) {
              function showLoader() { loader.classList.remove("hidden"); }
              function hideLoader() { loader.classList.add("hidden"); }
              imgEl.addEventListener("load", hideLoader);
              imgEl.addEventListener("error", hideLoader);

              function go(delta) {
                var idx = (state.mockupSlideIndex[pid] || 0) + delta;
                if (idx < 0) idx = imgs.length - 1;
                if (idx >= imgs.length) idx = 0;
                state.mockupSlideIndex[pid] = idx;
                badge.textContent = (idx + 1) + "/" + imgs.length;
                // If the target image is already decoded in cache, the load
                // event may fire synchronously — show the loader first, then
                // set src, so hideLoader's handler can reliably clear it.
                showLoader();
                imgEl.src = imgs[idx].src;
                // Safety net: if the browser's cache already has the image
                // complete=true, the load event may have already fired before
                // we attached — check and hide immediately.
                if (imgEl.complete && imgEl.naturalWidth > 0) hideLoader();
              }

              var prevBtn = document.createElement("button");
              prevBtn.className = "card-slide-nav card-slide-prev";
              prevBtn.innerHTML = "&#8249;";
              prevBtn.setAttribute("aria-label", "Previous mockup");
              prevBtn.setAttribute("type", "button");
              prevBtn.addEventListener("click", function(e) { e.stopPropagation(); go(-1); });

              var nextBtn = document.createElement("button");
              nextBtn.className = "card-slide-nav card-slide-next";
              nextBtn.innerHTML = "&#8250;";
              nextBtn.setAttribute("aria-label", "Next mockup");
              nextBtn.setAttribute("type", "button");
              nextBtn.addEventListener("click", function(e) { e.stopPropagation(); go(+1); });

              previewEl.appendChild(prevBtn);
              previewEl.appendChild(nextBtn);
            })(p.id, mockImages, img, ctrBadge, slideLoader);
          }
          _addIconBadge(previewEl, p.icon);
        } else if (hasDefaultMockup) {
          // Real Printify mockup cached on disk (Phase B): a photorealistic
          // photo of the actual product. Each product's warm art is a
          // different archive moment (see _DEFAULT_MOCKUP_PRODUCTS' `vibe`
          // keys in main.py), so the grid reads as a varied gallery rather
          // than 36 copies of one Sun.
          var realImg = new Image();
          realImg.alt = p.name + " with an example Sun";
          realImg.loading = "lazy";
          realImg.style.width = "100%";
          realImg.style.height = "100%";
          realImg.style.objectFit = "contain";
          // Grid cards display at ~150px — use the lightweight WebP thumbnail
          // (~20-30KB) when the warm manifest carries one, falling back to the
          // full 1200² PNG (~300-540KB) for older caches without thumbs. The
          // full url is still used for the download/print bundle elsewhere.
          realImg.src = defEntry.thumb_url || defEntry.url;
          var realPreviewEl = card.querySelector(".product-preview");
          realPreviewEl.innerHTML = "";
          realPreviewEl.appendChild(realImg);
          _addIconBadge(realPreviewEl, p.icon);
          // The photo shows an archive Sun, not the visitor's date. Say so.
          _lookNotice(realPreviewEl, "example", state.originalImage ? "Example Sun. Yours on the next step." : "Example Sun");
        } else if (state.originalImage && solarCanvas.width > 0) {
          var miniCanvas = document.createElement("canvas");
          miniCanvas.width = 160;
          miniCanvas.height = 160;
          var mctx = miniCanvas.getContext("2d");
          var variant = getSelectedVariantForProduct(p.id);
          drawProductMockup(mctx, p.id, solarCanvas.width, solarCanvas.height, variant);
          var canvasPreviewEl = card.querySelector(".product-preview");
          canvasPreviewEl.innerHTML = "";
          canvasPreviewEl.appendChild(miniCanvas);
          _addIconBadge(canvasPreviewEl, p.icon);
        }

        // Faint popularity badge, bottom-right of the preview (caddy-
        // corner from the type icon). Appended last so it survives the
        // innerHTML rebuilds the mockup/canvas paths do above.
        addStatsBadge(card.querySelector(".product-preview"), p);

        // Highlight selected product
        if (state.selectedProduct === p.id) card.classList.add("selected");

        // Route user-requested products to the "Your Requests" grid so they
        // visually group as session-only submissions. Everything else goes to
        // the main grid.
        if (p._isUserRequested) {
          card.classList.add("product-card-requested");
          if (userRequestsGrid) userRequestsGrid.appendChild(card);
          hasUserRequested = true;
        } else {
          _targetGridFor(p).appendChild(card);
        }
      });

      // Drop any category group that ended up empty (all members hidden,
      // featured, or routed to the requests grid) so no orphan headers show.
      Object.keys(_groupEls).forEach(function (k) {
        if (!_groupEls[k].inner.firstChild) _groupEls[k].wrap.remove();
      });

      // Show/hide the Your Requests section based on whether the session has
      // any requested products pending.
      if (userRequestsSection) {
        userRequestsSection.classList.toggle("hidden", !hasUserRequested);
      }

      // Bind the disclosure button: clicking it toggles the variant pane
      // below. The commit-to-editor flow has moved to the per-variant Select
      // button inside the pane (see renderVariantPanel). Also lazily loads
      // the variants from Printify the first time the pane is opened.
      var _allButtons = Array.from(productGrid.querySelectorAll(".product-buy-btn"));
      if (userRequestsGrid) {
        _allButtons = _allButtons.concat(Array.from(userRequestsGrid.querySelectorAll(".product-buy-btn")));
      }
      _allButtons.forEach(function(btn) {
        btn.addEventListener("click", function(e) {
          e.stopPropagation();
          var productId = btn.dataset.productId;
          var product = PRODUCTS.find(function(p) { return p.id === productId; });
          if (!product) return;
          // Product-first refactor: drop the !state.originalImage gate.
          // The user picks a product BEFORE the image is loaded; the
          // variant modal handles null source images cleanly.
          if (!product.blueprintId || !product.printProviderId) return;
          // Merged product (e.g. mug): the Pick-a-variant button must run
          // the colour chooser too, not just the card-body click — else
          // clicking the button skips straight to the single-variant
          // modal and the White/Black choice never appears.
          if (product.colorOptions && product.colorOptions.length > 1 &&
              typeof showColorChooser === "function") {
            showColorChooser(product);
            return;
          }
          // Primary flow: open the variant picker + confirm modal in one step.
          // The inline collapsible pane (toggleVariantPane / renderVariantPanel)
          // is no longer the entry point for selection — it's still rendered
          // when restored on the editor-engaged card so the user can change
          // variants without going through the modal again, but the click
          // here goes straight to the modal so first-time users finish in one
          // dialog instead of inline-expand → row-Select → confirm.
          showConfirmSelectModal(product, function() {
            commitProductSelection(product);
          });
        });
      });

      // Register all freshly-built cards with the IntersectionObserver so
      // scheduleMockupRefresh() can skip offscreen ones. Initial state assumes
      // all are visible until the observer's first callback runs (avoids a
      // blank first-paint when cards haven't been measured yet).
      if (typeof observeProductCards === "function") observeProductCards();

      // Restore the open variant panel for the selected product if variants are already cached
      // (renderProducts() resets all panels to hidden — re-show so slider adjustments don't close them)
      if (state.selectedProduct) {
        var selProductAfterRender = PRODUCTS.find(function(p) { return p.id === state.selectedProduct; });
        if (selProductAfterRender && selProductAfterRender.blueprintId && selProductAfterRender.printProviderId) {
          var rpCacheKey = selProductAfterRender.blueprintId + "_" + selProductAfterRender.printProviderId;
          if (variantCache[rpCacheKey]) {
            var rpCard = productGrid.querySelector('.product-card[data-product-id="' + state.selectedProduct + '"]');
            var rpPanel = rpCard ? rpCard.querySelector(".variant-panel") : null;
            if (rpPanel) {
              renderVariantPanel(rpPanel, selProductAfterRender, filterVariantsForProduct(selProductAfterRender, variantCache[rpCacheKey]));
              rpPanel.classList.remove("hidden");
            }
          }
        }
      }

      // Built LAST, once every card exists. Built any earlier and the groups
      // are still empty, so the skip-empty-groups guard skips all of them and
      // the TOC silently comes out blank.
      _buildCategoryToc();
    }

    // ── Shared commit path ───────────────────────────────────────
    // Called from the per-variant Select button in the variant pane (the
    // primary commit path). Primes state for the chosen product, then opens
    // the editor. Also kept general enough for legacy callers.
    // ── Split commit path (product-first refactor, commit 3) ────
    // commitProductChoice: variant Continue → transition to step
    // "image". Sets state.selectedProduct + crop ratio + card selected
    // class. Does NOT unhide the editor; the editor opens in
    // commitImageChoice once a source image has actually loaded.
    function commitProductChoice(product) {
      var productId = product.id;
      // Interest signal: the user committed this product as their
      // canvas. Counts toward the "clicks" column.
      recordStatEvent(productId, "click");
      recordFunnelStep("product_chosen");
      // Selecting a different product means the canvas will render at a new
      // aspect ratio; any previously uploaded Printify image is now stale.
      if (state.selectedProduct !== productId) {
        state.uploadedPrintifyId = null;
        state.uploadedPrintifyIdRaw = null;
        state.uploadedPrintifyIdFiltered = null;
      }
      state.selectedProduct = productId;
      // If the user hasn't manually picked a variant, treat the product's
      // `variantId` field as the active default.
      if (state.selectedVariantByProduct[productId] == null && product.variantId != null) {
        state.selectedVariantByProduct[productId] = product.variantId;
      }
      var effectiveAR = getEffectiveAspectRatio(product);
      if (effectiveAR && effectiveAR.w && effectiveAR.h) {
        state.cropRatio = effectiveAR.w + ":" + effectiveAR.h;
      }
      if (typeof _checkTextOverflow === "function") _checkTextOverflow();
      productGrid.querySelectorAll(".product-card").forEach(function(c) { c.classList.remove("selected"); });
      var userReqGrid = document.getElementById("userRequestsGrid");
      if (userReqGrid) userReqGrid.querySelectorAll(".product-card").forEach(function(c) { c.classList.remove("selected"); });
      var selectedCard = productGrid.querySelector('.product-card[data-product-id="' + productId + '"]')
        || (userReqGrid && userReqGrid.querySelector('.product-card[data-product-id="' + productId + '"]'));
      if (selectedCard) selectedCard.classList.add("selected");
      // Surface the product name in the editor section so when the user
      // reaches step "editor" they can see at a glance what they picked.
      // Gilly: "Let the type of object to be printed be centered and at
      // least h3 or h2 as appropriate."
      var nameEl = document.getElementById("editorSelectedProductName");
      if (nameEl) nameEl.textContent = product.name || product.id || "";
      // Transition to "image" step — vibe grid + configure panel become
      // the user's next surface. The breadcrumb bar surfaces "← {Product
      // name}" so they can rewind.
      if (typeof setStep === "function") setStep("image");
      if (typeof _renderBreadcrumb === "function") _renderBreadcrumb();
      // Eager sync (don't wait for the 5s persist tick): a refresh in the
      // few seconds right after picking a product, before anything else
      // happened, should still come back to this product rather than
      // demoting to step "product" for want of a `p` param.
      if (typeof _syncUrlParams === "function") _syncUrlParams();
    }

    // NEEDS-FIX (workflow wx5fi2brl, editor-state-persistence):
    // Save key editor state to localStorage after each significant
    // change so a reload mid-edit restores the user's work. Stores:
    // selectedProduct + activeVibeSlug + cropZoom + brightness/contrast
    // /saturation/hue + vignette + currentStep. Excludes images
    // (regenerated from manifest URLs on restore) + transient HQ
    // pipeline state. Restored on next bootstrap when the same
    // selectedProduct is present in the catalog. Throws are swallowed
    // so a full localStorage quota doesn't block the editor.
    var _STATE_PERSIST_KEY = "sunback.editorState.v1";
    function _persistEditorState() {
      try {
        var snap = {
          selectedProduct: state.selectedProduct,
          activeVibeSlug: state.activeVibeSlug,
          wavelength: state.wavelength,
          cropZoom: state.cropZoom,
          brightness: state.brightness,
          contrast: state.contrast,
          saturation: state.saturation,
          hue: state.hue,
          vignette: state.vignette,
          vignetteWidth: state.vignetteWidth,
          rotation: state.rotation,
          inverted: state.inverted,
          cropRatio: state.cropRatio,
          currentStep: state.currentStep,
          vibeMasterTier: state.vibeMasterTier,
          timestampStamp: state.timestampStamp,
          timestampPos: state.timestampPos,
          timestampVOffset: state.timestampVOffset,
          timestampScale: state.timestampScale,
          timestampColor: state.timestampColor,
          _savedAt: Date.now(),
        };
        localStorage.setItem(_STATE_PERSIST_KEY, JSON.stringify(snap));
      } catch (_e) {}
      // Piggyback the URL write-back on this function's existing cadence
      // (5 s while editing + beforeunload) instead of adding a new timer —
      // beforeunload firing right before a refresh is what makes "refresh
      // mid-edit" actually survive, since the reload reads back whatever
      // the address bar says.
      if (typeof _syncUrlParams === "function") _syncUrlParams();
    }
    function _restoreEditorState() {
      try {
        var raw = localStorage.getItem(_STATE_PERSIST_KEY);
        if (!raw) return null;
        var snap = JSON.parse(raw);
        if (!snap || typeof snap !== "object") return null;
        // Stale guard. This snapshot exists for ONE purpose: surviving a
        // refresh in the middle of an edit. It was being kept for 24 hours,
        // which meant any visit within a day of the last one silently resumed
        // mid-flow — a product already chosen, a wavelength already set, the
        // editor already open. The product picker was skipped entirely, the
        // 3D handoff confirmation never appeared, and the store looked like it
        // had opinions the visitor had never expressed.
        //
        // 30 minutes covers a real mid-edit refresh (which happens in seconds)
        // without turning a return visit into a resumed session.
        if (snap._savedAt && (Date.now() - snap._savedAt) > 30 * 60 * 1000) {
          localStorage.removeItem(_STATE_PERSIST_KEY);
          return null;
        }
        // Only a snapshot taken IN the editor represents work worth resuming.
        // Persistence also fires on step "image", so merely browsing the
        // pickers used to be enough to pin a product for the next visit.
        if (snap.currentStep !== "editor" && snap.currentStep !== "review") {
          snap.selectedProduct = null;
          snap.activeVibeSlug = null;
        }
        // Drop if the persisted product no longer exists in the catalog.
        if (snap.selectedProduct && !PRODUCTS.some(function (p) { return p.id === snap.selectedProduct; })) {
          return null;
        }
        return snap;
      } catch (_e) {
        return null;
      }
    }
    // Wire periodic persistence — fires every 5s while step ≥ editor
    // and on every storage-worthy event the editor emits.
    setInterval(function () {
      if (state.currentStep === "editor" || state.currentStep === "image") _persistEditorState();
    }, 5000);
    window.addEventListener("beforeunload", _persistEditorState);
    // Expose for testing.
    try { window.SolarArchive = window.SolarArchive || {};
          window.SolarArchive._persistEditorState = _persistEditorState;
          window.SolarArchive._restoreEditorState = _restoreEditorState; } catch (_e) {}

    // BLOCKER fix (persona sweep): _restoreEditorState was wired as
    // dead code — defined but never called. A user 90 seconds into
    // an edit who refreshes the page would land cold back at step
    // product even though the snapshot was sitting in localStorage.
    // Restore on bootstrap: apply non-image state (selectedProduct,
    // vibe slug, wavelength, slider values, crop/vignette/timestamp)
    // and let the rest of the pipeline rehydrate naturally when the
    // user clicks back into the same vibe.
    // Bare-landing rule (Gilly, 2026-08-15): a fresh visit to "/" with no
    // query and no step hash is the self-sufficient flat landing — it must
    // NOT silently resume a prior session (that was the ?p=&vibe=&#editor a
    // bare visit kept acquiring via restore + _syncUrlParams). A mid-edit
    // refresh still resumes: _syncUrlParams keeps ?p/?vibe/#editor in the
    // URL, so those visits aren't "bare".
    var _bareLanding = !window.location.search &&
                       (!window.location.hash || window.location.hash === "#");
    try {
      var _snap = _bareLanding ? null : _restoreEditorState();
      if (_snap) {
        // Stash the snapshot for downstream code paths that need it
        // (commitProductChoice, _activateVibe re-pickup, etc.). The
        // image-state restore is deferred — clicking the same vibe
        // card or wavelength tile naturally regenerates the image.
        // A handoff from the 3D experience is an explicit fresh intent and
        // must never be overridden by a resumed session — that is why the
        // confirmation bridge was not appearing.
        var _isHandoff = !!(_shareParams && _shareParams.d && _shareParams.wl);
        if (_snap.selectedProduct && !_isHandoff) {
          state.selectedProduct = _snap.selectedProduct;
        }
        if (_snap.activeVibeSlug) state.activeVibeSlug = _snap.activeVibeSlug;
        if (typeof _snap.wavelength === "number") state.wavelength = _snap.wavelength;
        // timestampStamp deliberately NOT restored — the caption stays OFF
        // by default every session (users opt in via the Timestamp tool).
        // Its position settings still restore so a re-enable lands where the
        // user last put it.
        ["cropZoom","brightness","contrast","saturation","hue",
         "vignette","vignetteWidth","rotation","inverted","cropRatio",
         "vibeMasterTier","timestampPos","timestampVOffset",
         "timestampScale","timestampColor"
        ].forEach(function (k) {
          if (_snap[k] !== undefined && _snap[k] !== null) state[k] = _snap[k];
        });
        try { window.SolarArchive._lastRestoredSnap = _snap; } catch (_e) {}
      }
    } catch (_e) {}

    // commitImageChoice: called by _installPreviewImage after a source
    // image actually loads (vibe-card / wavelength tile pipeline). Opens
    // the editor and transitions to step "editor". No-op if no product is
    // selected yet (deep-link / dev-console scenarios) — image stays
    // loaded, user picks a product first.
    function commitImageChoice() {
      // Any explicit continue releases the browse-hold (see
      // btnChangeWavelength / _installPreviewImage).
      state.holdImageStep = false;
      if (!state.selectedProduct) return;
      // The look question (Original vs Enhanced) hasn't been asked for this
      // Sun yet — ask it now, before the editor opens, instead of letting
      // the editor silently default to whichever tier happened to be ready
      // first. This is the single gateway to the editor regardless of
      // which order product/image were picked in (product-first commit
      // inside _installPreviewImage, or picking a product AFTER a vibe
      // card via commitProductSelection's "image already loaded" shim both
      // land here), so guarding once here covers every entry path instead
      // of duplicating the check at each call site.
      if (!state.handoffLook && dateInput && dateInput.value && state.wavelength &&
          typeof _showHandoffConfirm === "function") {
        _showHandoffConfirm(dateInput.value, _solarTimeValue(), state.wavelength, { afterPick: commitImageChoice });
        return;
      }
      var product = _currentSelectedProductObj();
      if (!product) return;
      updateSelectedProductPreview(product);
      editSection.classList.remove("hidden");
      syncCropRatioUI();
      // Transition the step machine FIRST so body.step-editor is
      // applied before _continueOpenEditor scrolls. Without this, the
      // body class is still step-image, #editSection is display:none
      // !important, and the scroll target is offscreen → no scroll
      // happens. Reorder for the new bug "moves to editor screen but
      // doesn't scroll up to the top of that screen".
      if (typeof setStep === "function") setStep("editor");
      if (typeof _renderBreadcrumb === "function") _renderBreadcrumb();
      // Editor-open side effects (cropZoom defaults, renderCanvas, scroll,
      // data-credits modal) live in _continueOpenEditor below.
      // setTimeout(0), NOT requestAnimationFrame: rAF is suspended on
      // hidden tabs (same class as the PR #48 checkout-modal deadlock), so
      // a deep link opened in a background tab never ran the editor-open
      // side effects — no MQ render, no HQ prewarm — until foregrounded.
      // The one-tick defer still lets the body-class swap flush before the
      // scroll measures layout.
      setTimeout(function () {
        _continueOpenEditor(product);
        // Belt-and-suspenders: force a quality-timeline repaint right
        // when the editor opens, so the bar matches whatever tier the
        // preview canvas is showing. _installPreviewImage already
        // called it once but state.hqFilterImage may have landed
        // between then and now (cache settle / RHEF promotion).
        try { if (typeof updateFilterTimelineUI === "function") updateFilterTimelineUI(); } catch (_e) {}
      });
    }

    // Look up the current product object by id from the PRODUCTS catalog.
    // Used by commitImageChoice to call updateSelectedProductPreview
    // without re-passing the product reference around.
    function _currentSelectedProductObj() {
      var pid = state.selectedProduct;
      if (!pid) return null;
      return (PRODUCTS && PRODUCTS.find) ? PRODUCTS.find(function (p) { return p.id === pid; }) : null;
    }

    // Backward-compat shim: existing callers that still call
    // commitProductSelection(product) get the combined behaviour —
    // commit the product choice, AND if an image is already loaded,
    // advance straight to the editor. Most call sites should be
    // migrated to call commitProductChoice + (when ready) the editor
    // opens via _installPreviewImage → commitImageChoice.
    function commitProductSelection(product) {
      commitProductChoice(product);
      if (state.originalImage) {
        commitImageChoice();
      }
    }
    // The remainder of the original commitProductSelection body — editor-
    // open side effects — is now keyed off commitImageChoice via the
    // _continueOpenEditor helper below. We extract it as a helper so
    // commitImageChoice can call it AFTER the editor section is visible.
    function _continueOpenEditor(product) {
      // Wake the origin NOW. The machine scales to zero and takes ~20s to
      // come back; editing (crop, pan, sliders) makes no backend calls, so a
      // user who spends a few minutes here can have the machine stop
      // underneath them and then eat a cold start on their HQ render — which
      // is what the 2026-07-23 tester hit as "Cannot reach backend".
      // Fire-and-forget: this is a warm-up, not a dependency.
      _warmBackend();

      // Buy intent: an image + a product are now in the editor. Start the
      // time-integrated print render in the background so checkout finds it
      // cached (no second wait). No-op for warm vibes / missing date.
      if (typeof _prewarmIntegratedHq === "function") _prewarmIntegratedHq();

      // Also start the display-tier HQ render so the "HQ Filtered" step in
      // the Quality timeline lights up (and auto-advances) on its own.
      // Without this the tier was structurally unreachable for custom dates
      // except by clicking it — the owner's "HQ never triggers on its own"
      // report (UX pass 2026-08-08). Dedup/caching inside
      // startHqFilterGeneration makes repeat editor opens free.
      try {
        if ((!state.activeVibeSlug || state.activeVibeSlug === "birthday") &&
            !state.hqReady && !state.hqFetching &&
            typeof dateInput !== "undefined" && dateInput && dateInput.value && state.wavelength) {
          startHqFilterGeneration(dateInput.value, state.wavelength, "rhef");
        }
      } catch (_e) {}

      // Default the editor to "Fill" crop (100%, edge-to-edge) + "Off"
      // vignette so the print area is covered completely the moment the
      // editor opens. Earlier we used "Full" (fits the whole source inside
      // the frame, may letterbox) but tester feedback was that the empty
      // bars looked like a bug. Users can switch to Fit/Full/Tile any time.
      // Reset also clears vigWidth and crop-edge feather so stale state
      // from an earlier product doesn't leak over.
      // If the user already adjusted cropZoom in the modal (variant pick) we
      // keep that value — _selectInModal also defaults it to 100, so this
      // branch usually no-ops on first engagement.
      if (state.originalImage) {
        if (state.cropZoom == null) state.cropZoom = 100;
        state.vignette = 0;
        state.vignetteWidth = 0;
        state.cropEdgeFeatherX = 0;
        state.cropEdgeFeatherY = 0;
        var cs = $("#cropSlider"),  cv  = $("#cropVal");
        var vs = $("#vignetteSlider"), vv = $("#vignetteVal");
        var vws = $("#vigWidthSlider"), vwv = $("#vigWidthVal");
        var cesx = $("#cropEdgeXSlider"), cevx = $("#cropEdgeXVal");
        var cesy = $("#cropEdgeYSlider"), cevy = $("#cropEdgeYVal");
        if (cs)   { cs.value   = state.cropZoom;    cv.textContent   = state.cropZoom + "%"; }
        if (vs)   { vs.value   = 100 - state.vignette; vv.textContent = state.vignette; }
        if (vws)  { vws.value  = state.vignetteWidth;  vwv.textContent = state.vignetteWidth; }
        if (cesx) { cesx.value = state.cropEdgeFeatherX; cevx.textContent = state.cropEdgeFeatherX; }
        if (cesy) { cesy.value = state.cropEdgeFeatherY; cevy.textContent = state.cropEdgeFeatherY; }
        if (typeof _syncPresetActiveButtons === "function") _syncPresetActiveButtons();
      }

      renderCanvas();
      updateProductSectionHeader();
      if (typeof updateBuyButtonState === "function") updateBuyButtonState();
      // Reveal the clock-customisation tab (and auto-activate it) when the
      // user picks a wall_clock product. Hidden for everything else. Without
      // this, the modal-driven selection path never showed the clock-numbers
      // controls — beta tester noticed they couldn't add 12 numerals around
      // the clock face anymore.
      if (typeof updateClockNumbersButtonVisibility === "function") updateClockNumbersButtonVisibility();
      if (_isWallClock(product.id)) {
        var clockTabBtn = document.querySelector('.edit-tab[data-tab="clock"]');
        if (clockTabBtn && !clockTabBtn.classList.contains("active")) clockTabBtn.click();
      }
      // Land the user on the PREVIEW (canvas + image-stage), not the
      // editor section's header. Before this fix, "scroll to editSection
      // start" put the toolbar at the top of the viewport and the actual
      // preview canvas — what the user came to see — sat below the fold
      // until they scrolled. The friction-audit agents flagged this as
      // the "preview created way at the top" complaint.
      var _scrollTarget = document.getElementById("imageStage") ||
                          editSection.querySelector(".editor-with-preview") ||
                          editSection;
      _scrollToEl(_scrollTarget, "start");
      // Surface the "behind the image" data-credits once per session, the
      // moment the user lands in the editor — every entry path (confirm
      // modal, mug colour chooser, etc.) routes through here. The delay
      // lets the scroll settle + _lastVisibleTop update so showInfo pins
      // the modal into the user's current view (embed) rather than at a
      // stale offset.
      if (typeof maybeShowDataCredits === "function") {
        // STRESS-010: friction agents flagged the auto-modal as covering
        // the canvas + tools immediately on editor mount. Delay long
        // enough that the user sees their image render + can start
        // editing first; if they're already engaging with the tools
        // (canvas click, slider drag, tab switch), skip the auto-pop
        // entirely — they clearly don't want the wall of text.
        setTimeout(function () {
          var userEngaging = false;
          var probe = function () { userEngaging = true; };
          var stage = document.getElementById("imageStage");
          var toolbar = document.querySelector(".edit-toolbar");
          if (stage) stage.addEventListener("pointerdown", probe, { once: true });
          if (toolbar) toolbar.addEventListener("pointerdown", probe, { once: true });
          // Quick check on next frame; if no engagement, schedule a
          // longer delay before the credits modal actually fires.
          requestAnimationFrame(function () {
            setTimeout(function () {
              if (userEngaging) return;
              if (typeof maybeShowDataCredits === "function") maybeShowDataCredits();
            }, 4500);  // 5s total from editor open: enough for image + first interaction
          });
        }, 500);
      }
    }

    // ── Reusable modal focus trap ────────────────────────────────
    // Keyboard-only users need Tab to cycle *within* the open modal
    // and Escape to dismiss it; their focus state should be restored
    // when the modal closes. A QA beta tester flagged that the
    // variant-picker and feedback modals both lacked this — Tab
    // walked through the underlying page chrome behind the modal.
    //
    // Usage:
    //   var release = installModalFocusTrap(modalEl, { onEscape: closeFn });
    //   // ...when closing:
    //   release();
    //
    // The trap:
    //  - finds focusable elements inside `modalEl` (form fields,
    //    buttons, anchors, [tabindex>=0]),
    //  - focuses the first one on the next frame,
    //  - cycles Tab / Shift+Tab,
    //  - calls onEscape on Escape,
    //  - on release() it removes its keydown handler and restores
    //    focus to whatever element was active when the trap installed.
    function _focusableInsideModal(root) {
      if (!root) return [];
      var sel = [
        "a[href]",
        "button:not([disabled])",
        "input:not([disabled]):not([type=hidden])",
        "select:not([disabled])",
        "textarea:not([disabled])",
        "[tabindex]:not([tabindex='-1']):not([disabled])"
      ].join(", ");
      return Array.prototype.filter.call(
        root.querySelectorAll(sel),
        function(el) {
          // Skip elements that are visually hidden — getClientRects()
          // returns an empty list for display:none / visibility:hidden.
          return el.offsetParent !== null || el === document.activeElement;
        }
      );
    }
    function installModalFocusTrap(modalEl, opts) {
      opts = opts || {};
      var previouslyFocused = document.activeElement;
      // Fallback focus host: a modal can open in a transient "loading…"
      // state with zero focusable children (no buttons rendered yet).
      // Without a focusable container, Tab would fall through to the
      // page behind the modal — focus escapes (Tom QA round-2). Give
      // the modal itself tabindex="-1" so it can hold focus and the Tab
      // handler always has somewhere to pin. Remember whether we added
      // the attribute so release() can leave the DOM as it found it.
      var _addedTabindex = false;
      if (!modalEl.hasAttribute("tabindex")) {
        modalEl.setAttribute("tabindex", "-1");
        _addedTabindex = true;
      }
      function onKey(e) {
        if (e.key === "Escape" && typeof opts.onEscape === "function") {
          e.preventDefault();
          opts.onEscape();
          return;
        }
        if (e.key !== "Tab") return;
        var focusables = _focusableInsideModal(modalEl);
        if (!focusables.length) {
          // No focusable children yet — keep focus on the modal
          // container instead of letting Tab escape to the page.
          e.preventDefault();
          if (document.activeElement !== modalEl) modalEl.focus();
          return;
        }
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        // The standard tab-cycle trick: if focus is on the last
        // element and the user Tabs forward, jump to first; on
        // first + Shift+Tab, jump to last. If focus is outside the
        // modal entirely (e.g. clicked off via mouse, then hit Tab),
        // pull it back to first.
        var active = document.activeElement;
        if (!modalEl.contains(active)) {
          e.preventDefault();
          first.focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
      document.addEventListener("keydown", onKey);
      // Focus the first focusable on the next frame so any layout
      // settling (e.g. animations, async content) doesn't steal it.
      // opts.initialFocus overrides "first focusable": a dialog whose own
      // container carries the label and description wants focus THERE, so
      // assistive tech reads the question before the first answer.
      //
      // A timer, not the requestAnimationFrame below, and not the touch guard
      // either: callers pass a container rather than an input, so there is no
      // soft keyboard to pop, and rAF does not fire at all in a background tab
      // (found while testing this — the dialog opened with focus still on
      // <body>). A tick is enough for the element to be visible, which is the
      // only thing the deferral was ever for.
      if (opts.initialFocus) {
        setTimeout(function () {
          try { opts.initialFocus.focus({ preventScroll: true }); } catch (_eIF) {}
        }, 0);
      } else requestAnimationFrame(function() {
        var fs = _focusableInsideModal(modalEl);
        // Skip programmatic focus on touch devices — iOS Safari pops
        // the soft keyboard when an input gets focus, and a tester
        // reported this as disorienting on the feedback modal.
        var isTouch = ('ontouchstart' in window) ||
                      (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
        if (isTouch) return;
        if (fs.length) fs[0].focus();
        // No focusable children yet (transient loading state) — park
        // focus on the modal container so the trap has an anchor and
        // a screen reader announces the dialog rather than the page
        // behind it.
        else modalEl.focus();
      });
      return function release() {
        document.removeEventListener("keydown", onKey);
        if (_addedTabindex) modalEl.removeAttribute("tabindex");
        // Restore focus to the previously-focused element so the
        // page reads naturally to a screen reader after dismissal.
        // Use a try/catch because the original element may have
        // been removed from the DOM in the meantime.
        try {
          if (previouslyFocused && typeof previouslyFocused.focus === "function") {
            previouslyFocused.focus();
          }
        } catch (_e) { /* element gone, skip */ }
      };
    }

    // Buy button in editor: start checkout for the selected product. Gated
    // on having a real Printify mockup generated — the canvas mockup is only
    // an approximation, and beta testers reported being surprised when their
    // Shopify product looked different than the editor preview. Forcing a
    // real mockup before "Create on Shopify" gives the user a true preview
    // to confirm against.
    function _hasRealMockup() {
      var pid = state.selectedProduct;
      if (!pid) return false;
      var entry = state.mockups[pid];
      if (entry && entry.images && entry.images.length > 0) return true;
      // Phase B fallback: when the user is still on the default landing
      // image (AR 2014-10-24, 193 Å) we have a pre-rendered photorealistic
      // Printify mockup cached on disk. That counts as "real" for the
      // gate — the user has already SEEN the actual-product preview in
      // the showcase tile, so making them click "Generate real mockup"
      // a second time is pure friction. The moment they personalize
      // (date/wavelength change → isDefaultActive=false), the gate
      // re-engages and the user has to generate a fresh mockup matching
      // their image. _saveDesignLocally synthesizes a mockup entry from
      // the manifest URL so the download bundle still gets the photo.
      if (state.isDefaultActive
          && defaultMockupEntry(state.wavelength, state.editorFilter, pid)) {
        return true;
      }
      return false;
    }

    // ── FITS-quality gating for prints / mockups ─────────────────
    // The JPG tier is a Helioviewer "preview" — fast but low-resolution
    // and routed through Helioviewer's takeScreenshot endpoint, which
    // carries its own attribution obligations. The Raw/RHEF tiers
    // come from VSO FITS via SunPy, and HQ RHEF is the same pipeline
    // at full resolution. We gate physical-product output behind
    // those FITS tiers so a tester (or worse, a buyer) doesn't end
    // up with a 384-pixel print on a 2400-pixel canvas blank.
    //
    // Tier readiness signals already in state:
    //   state.rhefImage         — RHEF MQ FITS ready
    //   state.rawBackendImage   — Raw MQ FITS ready
    //   state.hqReady           — HQ RHEF render finished
    //
    // _printQualityState returns one of: "no_image" | "jpg_only" |
    // "mq_ready" | "hq_ready". The buy / generate-mockup flows
    // branch on this.
    function _printQualityState() {
      if (!state.originalImage) return "no_image";
      if (state.hqReady) return "hq_ready";
      // The print upload composites onto the time-integrated 4096 render,
      // which _prewarmIntegratedHq kicks off at editor open. If that render
      // has RESOLVED, the print is genuinely HQ regardless of which display
      // tier the user is looking at — gating on state.hqReady alone made the
      // "still cooking" modal fire on every custom-date checkout, claiming a
      // render that (pre-2026-08-08) had never even been started (UX pass).
      if (_integratedHqReadyForCurrentSelection()) return "hq_ready";
      if (state.rhefImage || state.rawBackendImage) return "mq_ready";
      return "jpg_only";
    }
    // The look the print is rendered in: Original ("raw") or Enhanced
    // ("rhef"). The jpg tier is the Original look still loading.
    function _printLook() {
      return (state.editorFilter === "raw" || state.editorFilter === "jpg") ? "raw" : "rhef";
    }
    function _integratedHqCacheKeyForSelection() {
      var dateStr = (typeof dateInput !== "undefined" && dateInput && dateInput.value) ? dateInput.value : "";
      if (!dateStr || !state.wavelength) return null;
      return dateStr + "T" + _solarTimeValue() + "_" + state.wavelength + "_" + _printLook();
    }
    function _integratedHqReadyForCurrentSelection() {
      try {
        var k = _integratedHqCacheKeyForSelection();
        return !!(k && _integratedHqCache[k] && _integratedHqCache[k].url);
      } catch (_e) { return false; }
    }

    // Promote the editor's active filter to the highest available
    // tier before a mockup or buy goes through. Without this the
    // canvas (and the PNG uploaded to Printify) reflects whichever
    // tier the user happened to be looking at — which could be
    // JPG even when MQ/HQ FITS is already loaded in memory.
    // Returns true if the filter changed (caller may want to give
    // the renderer a tick to repaint before snapshotting).
    function _promoteFilterToBest() {
      var target = state.editorFilter;
      if (state.hqReady && target !== "hq_rhef") {
        target = "hq_rhef";
      } else if (state.rhefImage && target !== "rhef" && target !== "hq_rhef") {
        target = "rhef";
      } else if (state.rawBackendImage && target === "jpg") {
        target = "raw";
      }
      // An explicit "Original" pick (handoff bridge or the editor's own
      // toggle — "last explicit choice wins") is a hard ceiling: this
      // function exists so checkout/mockup generation never ships a
      // low-res JPG when better data already landed, but silently
      // shipping "Enhanced" to someone who picked "Original" is a
      // different, worse bug (the live one this fixes). "rhef" itself is
      // not a ceiling here — hq_rhef is the same look at higher
      // resolution, so that promotion still runs.
      if (state.handoffLook === "raw") target = "raw";
      if (target === state.editorFilter) return false;
      // applyFilterInstant exists earlier in the file and handles the
      // canvas re-render + UI sync; fall back to a direct write +
      // renderCanvas if it's somehow not available.
      if (typeof applyFilterInstant === "function") {
        applyFilterInstant(target);
      } else {
        state.editorFilter = target;
        if (typeof renderCanvas === "function") renderCanvas();
      }
      return true;
    }

    // Soft-block helper: returns true if the user is clear to print
    // and false otherwise (after showing an explanatory modal /
    // toast). When mq_ready but not hq_ready, prompts the user to
    // confirm submitting at MQ resolution rather than waiting for
    // HQ — defaults the affirmative action to "wait" so the safer
    // choice is a single Enter press.
    //
    // confirmFn(true) is called when the user explicitly chooses to
    // proceed with the current tier. confirmFn(false) means "wait" /
    // "cancel" — caller does nothing.
    // Always signals through confirmFn, including on the refuse paths. The
    // two early returns below used to `return` outright, so a caller that
    // released its double-click latch inside the callback (all three of them
    // do) left that latch stuck at "1" — the Buy button then silently
    // no-oped until a page reload. Passing false keeps every caller's
    // `if (!ok)` / `finally { _unbusy(); }` honest.
    // The look a decoupled order will be printed in, or null when it is not
    // certain. With only the preview tier loaded, the editor has not yet
    // shown either look, so only an explicit Original/Enhanced pick counts.
    function _decoupleLook(quality) {
      var pick = state.handoffLook;
      if (pick === "raw" || pick === "jpg") return "raw";
      if (pick === "rhef" || pick === "hq_rhef") return "rhef";
      return quality === "mq_ready" ? _printLook() : null;
    }
    // The server can rebuild this print from parameters alone (mirrors
    // print_compose.supports_params and order_regen.clean_recipe).
    function _decoupleRecipe(quality) {
      try {
        var dateStr = (dateInput && dateInput.value) || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !state.wavelength) return null;
        if (state.isDimensional) return null;
        var look = _decoupleLook(quality);
        if (!look) return null;
        var params = _printParams();
        if (params.textOverlay || params.timestampStamp || params.dualPanel || params.clockNumbers) return null;
        // panX/panY are in the pixels of the image the editor pans (the
        // preview); print_compose rescales them to the full-resolution
        // source only when it knows that reference size.
        var ref = state.originalImage;
        if (!ref || !ref.naturalWidth || !ref.naturalHeight) return null;
        params.panRefW = ref.naturalWidth;
        params.panRefH = ref.naturalHeight;
        var product = _currentSelectedProductObj();
        var variantId = product ? (state.selectedVariantByProduct[product.id] || product.variantId) : null;
        if (!variantId) return null;
        return { date: dateStr, time: _solarTimeValue(), wavelength: Number(state.wavelength),
                 look: look, params: params, variant_id: Number(variantId) };
      } catch (_e) { return null; }
    }
    function _gatePrintQuality(confirmFn, opts) {
      var quality = _printQualityState();
      state._ckDecoupleRecipe = null;
      if (quality === "no_image") {
        showInfo("No Image Yet",
          "Pick an image first — tap a vibe tile or open Customize. The editor opens automatically once the preview lands.");
        confirmFn(false);
        return;
      }
      // Checkout decouple: the buyer pays now on the preview and the
      // full-resolution print is built after payment, before production.
      if (opts && opts.forCheckout && CHECKOUT_DECOUPLE &&
          (quality === "jpg_only" || quality === "mq_ready")) {
        var recipe = _decoupleRecipe(quality);
        if (recipe) {
          state._ckDecoupleRecipe = recipe;
          if (quality === "mq_ready") _promoteFilterToBest();
          confirmFn(true);
          return;
        }
      }
      if (quality === "jpg_only") {
        showInfo("Waiting for Science Image",
          "The full-resolution image is still downloading from the SDO archive. " +
          "Prints need a sharp enough image so they don't look blurry on a large canvas. " +
          "Hang tight — this usually finishes in 30–90 seconds, and the Quality timeline above the canvas shows progress.");
        confirmFn(false);
        return;
      }
      if (quality === "mq_ready") {
        showModal(
          "Your sharpest image isn't ready yet",
          "You're about to submit at <strong>medium quality</strong>: the print will look good, but " +
          "we're still preparing your highest-resolution image in the background; it produces the sharpest large-format prints " +
          "(1&ndash;3 minutes). " +
          "Wait for it, or use what's ready now?",
          function() {
            // User explicitly chose to proceed at MQ. Promote the
            // editor filter to whichever MQ tier is loaded so the
            // canvas reflects the highest available science data
            // before the upload snapshot is taken.
            _promoteFilterToBest();
            confirmFn(true);
          },
          "Use what's ready now",
          "Submitting…"
        );
        // showModal's default close-on-cancel handles the "wait" path —
        // we just don't fire confirmFn for the cancel button. Make the
        // wait ACTIONABLE: the modal's claim is only true if the print
        // render is actually in flight, so (a) kick it if it somehow
        // isn't, and (b) toast when it lands so the user knows to hit
        // checkout again instead of waiting on a signal that never
        // came (the pre-2026-08-08 deadlock).
        try {
          var _k = _integratedHqCacheKeyForSelection();
          if (_k) {
            if (!_integratedHqCache[_k] && typeof _prewarmIntegratedHq === "function") _prewarmIntegratedHq();
            var _e2 = _integratedHqCache[_k];
            if (_e2 && _e2.promise && !_e2._toastArmed) {
              _e2._toastArmed = true;
              _e2.promise.then(function (url) {
                if (url) showToast("Print-quality render finished — checkout will now use it.", "success");
              });
            }
          }
        } catch (_e) {}
        return;
      }
      // hq_ready — promote to HQ if not already there, then pass.
      _promoteFilterToBest();
      confirmFn(true);
    }
    function updateBuyButtonState() {
      if (!btnBuyInEditor) return;
      // Beta still hard-gates on a real Printify mockup (the zip bundle
      // is useless without one). Prod treats the mockup as a soft nudge —
      // see the B3 note below.
      var hasMock = _hasRealMockup();
      if (BETA_MODE) {
        var betaReady = !!state.selectedProduct && hasMock;
        btnBuyInEditor.disabled = !betaReady;
        btnBuyInEditor.classList.toggle("buy-locked", !betaReady);
        if (typeof _applyBetaModeUI === "function") _applyBetaModeUI();
        return;
      }
      // Launch review B3: the mockup is a PREVIEW aid — checkout uploads
      // the editor canvas composite and never consumes it. Requiring a
      // manual "Generate real mockup" click before Buy was pure friction
      // at peak intent, so it's a soft nudge now: the button stays
      // enabled with a product selected; skipping the mockup adds a
      // caution line to the confirm modal instead.
      var ready = !!state.selectedProduct;
      btnBuyInEditor.disabled = !ready;
      btnBuyInEditor.classList.toggle("buy-locked", !ready);
      btnBuyInEditor.title = hasMock
        ? "Prepares your custom product, then takes you to Shopify's secure checkout. Nothing is charged until you pay there."
        : "Prepares your custom product, then takes you to Shopify's secure checkout. Nothing is charged until you pay there. Tip: 'See it on the real product' shows the finished item first.";
      // Inline hint — tooltip alone is invisible on touch devices, so
      // render a visible one-liner (persona-sweep finding). Now a SOFT
      // tip (B3): checkout is never locked behind the mockup, we just
      // point at the preview affordance until one exists. Placed AFTER
      // the action bar (not inside it) so it doesn't clobber the
      // Generate / Download buttons' flex row.
      try {
        var hint = document.getElementById("editorBuyLockHint");
        var bar = document.getElementById("editorActionBar");
        if (!hint && bar && bar.parentNode) {
          hint = document.createElement("div");
          hint.id = "editorBuyLockHint";
          hint.className = "editor-buy-lock-hint";
          bar.parentNode.insertBefore(hint, bar.nextSibling);
        } else if (hint && bar && bar.parentNode && hint.parentNode === bar) {
          // Migrate any old in-bar hint left over from the previous
          // build to the new external slot.
          bar.parentNode.insertBefore(hint, bar.nextSibling);
        }
        if (hint) {
          if (!ready || hasMock) {
            hint.style.display = "none";
            hint.textContent = "";
          } else {
            hint.style.display = "";
            hint.innerHTML = '<i class="fas fa-lightbulb" aria-hidden="true"></i> ' +
                             'Tip: <strong>See it on the real product</strong> shows the finished item before you buy.';
          }
        }
      } catch (_e) {}
    }
    // Beta-mode: the same button does a local PNG download instead of
    // triggering real Printify checkout. Keeps testers' credit cards
    // (and the operator's Printify wholesale bill) safely out of the
    // loop while still letting the full editor flow get exercised.
    function _applyBetaModeUI() {
      // Page-level beta cues (title badge + orange sub-banner) show only
      // once /store-config has CONFIRMED beta is on — never optimistically
      // during the cold-start unknown window (the buy button stays locked
      // meanwhile via the BETA_MODE gate below, so this is display-only).
      if (BETA_MODE && betaConfirmed) {
        document.body.classList.add("beta-mode-active");
        // Beta copy is injected HERE, not shipped in the static markup —
        // a skeptical shopper reading the live store's DOM found the
        // hidden "purchases are disabled" strings and nearly concluded
        // checkout was theater (persona round, 2026-08-09).
        var bannerTextEl = document.getElementById("betaBanner");
        if (bannerTextEl && !bannerTextEl.textContent.trim()) {
          bannerTextEl.innerHTML = '<i class="fas fa-flask" aria-hidden="true"></i> Beta mode tests the front-end, but purchases are disabled.';
        }
        var thanksTitleEl = document.getElementById("betaThanksTitle");
        if (thanksTitleEl && !thanksTitleEl.textContent.trim()) {
          // DRAFT copy (MH-16 Step 4.5): tone is Gilly's call. Was
          // "Thanks for testing My Heliograph!", which read as "not a
          // real shop yet" to a buyer (vault projects/solar-archive.md:806).
          thanksTitleEl.textContent = "Your design is saved";
        }
        var thanksBodyEl = document.getElementById("betaThanksBody");
        if (thanksBodyEl && !thanksBodyEl.textContent.trim()) {
          thanksBodyEl.textContent = "Your design is saved to your downloads. Purchasing will be enabled once the store is live — thanks for trying it out!";
        }
        var titleEl = document.getElementById("appTitle");
        if (titleEl && !titleEl.querySelector(".app-title-beta-badge")) {
          var badge = document.createElement("span");
          badge.className = "app-title-beta-badge";
          badge.textContent = "BETA";
          titleEl.appendChild(badge);
        }
        // Mobile UX (audit 2026-05-22): the orange beta banner eats
        // ~52 px above the picker. The H1 already carries a BETA pill,
        // so the banner is partly redundant. Add a tap-to-dismiss × on
        // narrow viewports; once dismissed the choice persists for the
        // session (sessionStorage, not local — testers should still see
        // it on a fresh visit).
        var banner = document.getElementById("betaBanner");
        if (banner && !banner.querySelector(".beta-banner-dismiss")) {
          var dismissed = false;
          try { dismissed = sessionStorage.getItem("sa_beta_banner_dismissed") === "1"; } catch (_e) {}
          if (dismissed) {
            banner.style.display = "none";
          } else if (window.matchMedia && window.matchMedia("(max-width: 749px)").matches) {
            var x = document.createElement("button");
            x.type = "button";
            x.className = "beta-banner-dismiss";
            x.setAttribute("aria-label", "Dismiss beta notice");
            x.textContent = "×";
            x.style.cssText = "background:none;border:0;color:inherit;font-size:18px;line-height:1;margin-left:8px;padding:0 4px;cursor:pointer;opacity:0.7;";
            x.addEventListener("click", function () {
              banner.style.display = "none";
              try { sessionStorage.setItem("sa_beta_banner_dismissed", "1"); } catch (_e) {}
            });
            banner.appendChild(x);
          }
        }
      } else {
        document.body.classList.remove("beta-mode-active");
        var existingBadge = document.querySelector("#appTitle .app-title-beta-badge");
        if (existingBadge) existingBadge.remove();
      }
      if (!btnBuyInEditor || !BETA_MODE) return;
      var lbl = document.getElementById("btnBuyLabel");
      if (lbl) lbl.textContent = "Download your design";
      // Gate the button on having a real mockup ready, matching prod.
      // The zip bundle is only useful with mockups inside it — a PNG-
      // only download leaves the tester wondering whether the mockup
      // step worked. Disabled state + the "Generate real mockup first"
      // tooltip steer them to hit that button first.
      // Single source of truth: _hasRealMockup() also accepts the Phase B
      // default-landing manifest entry as "real" so the gate doesn't block
      // when the user hasn't personalized away from the showcase image.
      var hasMocks = _hasRealMockup();
      btnBuyInEditor.title = hasMocks
        ? "Beta: save your design + all generated product mockups as a .zip."
        : "Use 'See it on the real product' in the preview pane first, then download the bundle.";
      btnBuyInEditor.disabled = !hasMocks;
      btnBuyInEditor.classList.toggle("buy-locked", !hasMocks);
      // Swap the icon for a download glyph.
      var icon = btnBuyInEditor.querySelector("i");
      if (icon) icon.className = "fas fa-download";
    }


    // Shared buy entry point. Called by the editor's Buy button AND by the
    // size modal's "Add to cart", which lets a user skip the editor entirely
    // when the mockup they're already looking at is what they want.
    // `product` is optional: defaults to the current selection.
    function _startBuyFlow(product) {
      product = product || PRODUCTS.find(function(p) { return p.id === state.selectedProduct; });
      if (!product) return;
      // Double-click guard (persona-sweep finding): a rapid double-
      // tap was firing _gatePrintQuality twice — in beta that meant
      // two downloads + the "buy" analytics event firing twice; in
      // real-money mode it could fire two Printify product-create
      // jobs ($$). dataset.busy is the same pattern used on the
      // mockup-generate button (line ~2347). Keyed on the editor button
      // even when the modal starts the flow, so the two entry points
      // share one latch and can't both be in flight.
      var latch = btnBuyInEditor || document.body;
      if (latch.dataset.busy === "1") return;
      latch.dataset.busy = "1";
      function _unbusy() { latch.dataset.busy = ""; }

      // Beta path: save a local PNG instead of triggering Shopify.
      // Still apply the FITS-quality gate so testers don't walk
      // away with a 384-px placeholder thinking it's the real
      // thing — same blast-radius if/when they hand the PNG to
      // someone for a one-off print outside this app.
      if (BETA_MODE) {
        _gatePrintQuality(function(ok) {
          try { if (ok) saveDesignLocally(); } finally { _unbusy(); }
        });
        return;
      }

      // B3: no hard mockup gate — the mockup is preview-only (checkout
      // uploads the canvas composite). Skipping it just adds a caution
      // line to the confirm modal.
      var mockupSkipped = !_hasRealMockup();
      _gatePrintQuality(function(ok) {
        try { if (ok) startCheckout(product, mockupSkipped); } finally { _unbusy(); }
      }, { forCheckout: true });
    }

    if (btnBuyInEditor) {
      btnBuyInEditor.addEventListener("click", function() {
        if (btnBuyInEditor.disabled) return;
        if (!state.selectedProduct) return;
        _startBuyFlow();
      });
      updateBuyButtonState();
    }

    // ── Full Catalog Browser ──────────────────────────────────────
    var catalogModal = document.getElementById("catalogModal");
    var catalogCache = null; // cached blueprint list

    // The "Browse More Products" entry button was removed in favour of
    // the in-modal catalog search inside the Request-a-product feedback
    // pane (which has chips, prices, and mockups). The openCatalog()
    // / catalogModal flow below is left for now in case we want to
    // re-attach an entry point — nothing else calls it.

    function openCatalog() {
      catalogModal.classList.remove("hidden");
      catalogModal.innerHTML =
        '<div class="catalog-header">' +
          '<h2><i class="fas fa-th-large"></i> Printify Catalog</h2>' +
          '<input class="catalog-search" id="catSearch" type="text" placeholder="Search products…">' +
          '<button class="catalog-close" id="catClose" type="button" aria-label="Close catalog"><i class="fas fa-times" aria-hidden="true"></i></button>' +
        '</div>' +
        '<div class="catalog-body" id="catBody">' +
          '<div class="catalog-loading"><div class="spinner"></div>Loading catalog…</div>' +
        '</div>';

      document.getElementById("catClose").addEventListener("click", closeCatalog);

      if (catalogCache) {
        renderCatalogGrid(catalogCache);
        setupCatalogSearch();
      } else {
        fetchWithTimeout(API_BASE + "/api/printify/blueprints", {}, 45000)
          .then(function(r) { return r.json(); })
          .then(function(data) {
            catalogCache = Array.isArray(data) ? data : [];
            renderCatalogGrid(catalogCache);
            setupCatalogSearch();
          })
          .catch(function(err) {
            document.getElementById("catBody").innerHTML =
              '<div class="catalog-loading" style="color:var(--accent-flare);">' +
              '<i class="fas fa-exclamation-circle"></i> Failed to load catalog: ' + err.message +
              '</div>';
          });
      }
    }

    function closeCatalog() {
      catalogModal.classList.add("hidden");
      catalogModal.innerHTML = "";
    }

    function renderCatalogGrid(items) {
      var body = document.getElementById("catBody");
      var html = '<div class="catalog-grid" id="catGrid">';
      items.forEach(function(bp) {
        var img = bp.images && bp.images.length > 0 ? bp.images[0] : "";
        html += '<div class="catalog-item" data-bpid="' + bp.id + '" data-name="' +
          (bp.title || "").replace(/"/g, "&quot;") + '">' +
          (img ? '<img src="' + img + '" alt="" loading="lazy">' :
            '<div style="width:100%;aspect-ratio:1;background:var(--bg-deep);border-radius:6px;display:flex;align-items:center;justify-content:center;color:var(--text-dim);"><i class="fas fa-box" style="font-size:2rem;"></i></div>') +
          '<div class="cat-name">' + (bp.title || "Product #" + bp.id) + '</div>' +
          '</div>';
      });
      html += '</div>';
      body.innerHTML = html;

      // Click handler for each blueprint
      document.getElementById("catGrid").addEventListener("click", function(e) {
        var item = e.target.closest(".catalog-item");
        if (!item) return;
        var bpId = parseInt(item.dataset.bpid, 10);
        var bpName = item.dataset.name;
        showProviderStep(bpId, bpName);
      });
    }

    function setupCatalogSearch() {
      var searchInput = document.getElementById("catSearch");
      if (!searchInput) return;
      searchInput.addEventListener("input", function() {
        var q = searchInput.value.toLowerCase().trim();
        if (!catalogCache) return;
        if (!q) {
          renderCatalogGrid(catalogCache);
          return;
        }
        var filtered = catalogCache.filter(function(bp) {
          return (bp.title || "").toLowerCase().indexOf(q) !== -1 ||
                 String(bp.id).indexOf(q) !== -1;
        });
        renderCatalogGrid(filtered);
      });
    }

    function showProviderStep(bpId, bpName) {
      var body = document.getElementById("catBody");
      body.innerHTML =
        '<div class="catalog-step2">' +
          '<button class="catalog-back" id="catBack"><i class="fas fa-arrow-left"></i> Back to catalog</button>' +
          '<h3>' + bpName + '</h3>' +
          '<div class="catalog-loading"><div class="spinner"></div>Loading providers &amp; variants…</div>' +
        '</div>';

      document.getElementById("catBack").addEventListener("click", function() {
        renderCatalogGrid(catalogCache);
        setupCatalogSearch();
      });

      // Try common print providers in order until one has variants for this blueprint
      tryFetchVariants(bpId, bpName, [16, 29, 99, 1, 6, 28, 27, 55, 58, 44, 3]);
    }

    function tryFetchVariants(bpId, bpName, providerIds) {
      if (providerIds.length === 0) {
        var body = document.getElementById("catBody");
        if (body) {
          body.querySelector(".catalog-step2").innerHTML =
            '<button class="catalog-back" id="catBack2"><i class="fas fa-arrow-left"></i> Back</button>' +
            '<h3>' + bpName + '</h3>' +
            '<p style="color:var(--text-secondary);margin-top:12px;">No providers/variants found for this product. ' +
            'Try a different product or check the Printify dashboard.</p>';
          document.getElementById("catBack2").addEventListener("click", function() {
            renderCatalogGrid(catalogCache);
            setupCatalogSearch();
          });
        }
        return;
      }

      var pid = providerIds[0];
      var remaining = providerIds.slice(1);

      fetchWithTimeout(API_BASE + "/api/printify/blueprints/" + bpId + "/providers/" + pid + "/variants", {}, 30000)
        .then(function(r) {
          if (!r.ok) throw new Error("status " + r.status);
          return r.json();
        })
        .then(function(data) {
          var variants = data.variants || data;
          if (!Array.isArray(variants) || variants.length === 0) {
            throw new Error("empty");
          }
          showVariantPicker(bpId, bpName, pid, variants);
        })
        .catch(function() {
          tryFetchVariants(bpId, bpName, remaining);
        });
    }

    function showVariantPicker(bpId, bpName, providerId, variants) {
      var body = document.getElementById("catBody");
      if (!body) return;
      var step2 = body.querySelector(".catalog-step2");
      if (!step2) return;

      var html =
        '<button class="catalog-back" id="catBack3"><i class="fas fa-arrow-left"></i> Back to catalog</button>' +
        '<h3>' + bpName + '</h3>' +
        '<p style="color:var(--text-dim);font-size:0.82rem;margin-bottom:12px;">Select a variant to add:</p>' +
        '<div class="catalog-variant-list">';

      variants.forEach(function(v) {
        var label = v.title || ((v.options || {}).size || "") + " " + ((v.options || {}).color || "") || "Variant " + v.id;
        html += '<button class="catalog-variant-btn" data-vid="' + v.id + '">' +
          '<span>' + label.trim() + '</span>' +
          '<span class="var-detail">ID: ' + v.id + '</span>' +
          '</button>';
      });

      html += '</div>';
      step2.innerHTML = html;

      document.getElementById("catBack3").addEventListener("click", function() {
        renderCatalogGrid(catalogCache);
        setupCatalogSearch();
      });

      step2.querySelector(".catalog-variant-list").addEventListener("click", function(e) {
        var btn = e.target.closest(".catalog-variant-btn");
        if (!btn) return;
        var vid = parseInt(btn.dataset.vid, 10);
        addCatalogProduct(bpId, bpName, providerId, vid);
      });
    }

    function addCatalogProduct(bpId, bpName, providerId, variantId) {
      // Product ID is per blueprint+provider (all variants are included at checkout)
      var newId = "catalog_" + bpId + "_" + providerId;

      // Check if already in PRODUCTS
      var existing = PRODUCTS.find(function(p) { return p.id === newId; });
      if (!existing) {
        PRODUCTS.push({
          id: newId,
          name: bpName,
          desc: "All sizes & colors included",
          icon: "fa-box",
          price: "Catalog",
          checkoutPrice: 2999,
          blueprintId: bpId,
          printProviderId: providerId,
          position: "front"
        });
      }

      if (state.selectedProduct !== newId) {
        state.uploadedPrintifyId = null;
        state.uploadedPrintifyIdRaw = null;
        state.uploadedPrintifyIdFiltered = null;
      }
      state.selectedProduct = newId;
      closeCatalog();
      renderProducts();
      showToast("Added: " + bpName);
    }

    // ── Canvas-to-base64 helper for Printify uploads ──────────
    function getCanvasBase64() {
      // Export the current solar canvas as a base64 string for Printify.
      // Re-render with `_burningCanvas` flag so the on-screen frame border,
      // guide lines, and any live (un-burned) text overlay are excluded from
      // the image sent to Printify. Those are editing aids, not product art.
      // Set `_fullResRender` so the pixel-work branch in renderCanvas uses
      // the main canvas directly (no 1/4 downsample) — print output must
      // stay at full source resolution.
      var wasBurning = state._burningCanvas;
      var wasFullRes = state._fullResRender;
      state._burningCanvas = true;
      state._fullResRender = true;
      try { renderCanvas(); } catch (_e) {}

      var product = (typeof PRODUCTS !== "undefined" && state.selectedProduct)
        ? PRODUCTS.find(function(p) { return p.id === state.selectedProduct; })
        : null;
      var isCircularProduct = (state.selectedProduct === "wall_clock") ||
        (product && product.printShape === "circle");
      // Dual-panel "match" mode: the editor canvas is the single-face
      // aspect, but Printify expects a wraparound (front + back). Build
      // the upload PNG by concatenating two copies of the canvas side-
      // by-side so the same design lands on both faces. "span" mode
      // skips this — the canvas is already at panel aspect.
      var dualPanelMatch = !!(
        product && product.dualPanel && product.panelAspectRatio
        && ((state.dualPanelModeByProduct && state.dualPanelModeByProduct[product.id]) || "match") === "match"
      );

      var maxDim = 4096;
      var sw = solarCanvas.width;
      var sh = solarCanvas.height;
      // When concatenating, the LONG dimension of the export is 2 ×
      // face width, so the maxDim cap has to clamp the doubled width
      // (otherwise we'd silently over-shrink and lose fidelity on the
      // single face). For non-dual exports the formula reduces to the
      // original sw cap.
      var longDimAfter = dualPanelMatch ? Math.max(sw * 2, sh) : Math.max(sw, sh);
      var scale = Math.min(1, maxDim / longDimAfter);
      var ew = Math.round(sw * scale);
      var eh = Math.round(sh * scale);

      var exportW = dualPanelMatch ? ew * 2 : ew;
      var exportH = eh;
      var exportCanvas = document.createElement("canvas");
      exportCanvas.width = exportW;
      exportCanvas.height = exportH;
      var ectx = exportCanvas.getContext("2d");
      ectx.drawImage(solarCanvas, 0, 0, ew, eh);
      if (dualPanelMatch) {
        // Paint the same canvas on the right half. Printify's panel
        // maps left→back, right→front (verified by inspection on the
        // hardcover-journal mockup) — both halves carry the user's
        // design so front and back come out identical.
        ectx.drawImage(solarCanvas, ew, 0, ew, eh);
      }

      // Print upload is always LOSSLESS PNG now (Option A): the whole point
      // of the 4k HQ pipeline is a pristine print, so we don't re-lossy it on
      // export. Printify accepts the ~34 MB base64 (verified), and the upload
      // cap was raised to match. PNG also preserves alpha for the transparent-
      // vignette / circular-product cases that JPEG used to black-box.
      var dataUrl = exportCanvas.toDataURL("image/png");

      // Restore on-screen view (with border/guides/text overlay) for the editor.
      state._burningCanvas = wasBurning || false;
      state._fullResRender = wasFullRes || false;
      try { renderCanvas(); } catch (_e) {}

      return dataUrl.split(",")[1];
    }

    // ── Auto-generate Printify mockups after preview ───────────

    // Mirror mockup-status text into the polite aria-live region so
    // screen-reader users hear "Generating mockup…" / "Mockup ready"
    // / "Mockups unavailable: …" / etc. alongside sighted users.
    // The visible element uses `innerHTML` with icons + colored spans;
    // we strip to plain text for the live region so AT reads just
    // the message. One observer covers every update site without
    // having to touch each call.
    (function() {
      if (typeof MutationObserver === "undefined") return;
      var statusRegion = document.getElementById("statusRegion");
      var mockupStatusEl = document.getElementById("mockupStatus");
      if (!statusRegion || !mockupStatusEl) return;
      var lastAnnounced = "";
      var obs = new MutationObserver(function() {
        var txt = (mockupStatusEl.textContent || "").replace(/\s+/g, " ").trim();
        if (txt && txt !== lastAnnounced) {
          lastAnnounced = txt;
          // Sam P1 round-2 (WCAG 4.1.3): route mockup errors (marked
          // by the exclamation-triangle icon in the rendered HTML) to
          // the assertive #alertRegion so AT users are interrupted;
          // routine progress stays polite via #statusRegion.
          var isError = !!mockupStatusEl.querySelector(".fa-exclamation-triangle");
          if (isError && typeof announceAlert === "function") {
            announceAlert(txt);
          } else {
            statusRegion.textContent = txt;
          }
        }
      });
      obs.observe(mockupStatusEl, { childList: true, characterData: true, subtree: true });
    })();

    var mockupStatus = $("#mockupStatus");

    /**
     * Generate Printify mockups.
     * @param {string} variant - "raw" or "filtered". Determines which cache + upload ID to use.
     * @param {string} [productId] - If provided, generate mockup only for this product (e.g. from floating preview pane).
     */
    function autoGenerateMockups(variant, productId, onDone) {
      variant = variant || "raw";
      // onDone(err|null) \u2014 optional completion callback. Called once,
      // regardless of success or failure. The button click handler
      // uses this to clear the spinner state. Other callers pass
      // nothing and the callback is a no-op.
      var _settle = (typeof onDone === "function") ? onDone : function() {};
      var isFiltered = (variant !== "raw");
      var targetCache = isFiltered ? state.mockupsFiltered : state.mockupsRaw;
      var uploadIdKey = isFiltered ? "uploadedPrintifyIdFiltered" : "uploadedPrintifyIdRaw";

      var ready = PRODUCTS.filter(function(p) { return p.blueprintId && p.printProviderId && p.variantId; });
      if (productId) ready = ready.filter(function(p) { return p.id === productId; });
      if (ready.length === 0 || !state.originalImage) {
        _settle(new Error(state.originalImage ? "Product not ready" : "No image loaded"));
        return;
      }

      var needsMockup = ready.filter(function(p) { return !targetCache[p.id]; });
      if (needsMockup.length === 0) {
        // Already mocked for this variant. This used to return with no visible
        // change at all, which reads as a dead button — the display alias in
        // updateMockupDisplay() can point at a DIFFERENT bucket than the one we
        // just found populated, so "already done" wasn't necessarily on screen.
        // Show it and say so. (Conner: "clicking generate mockup appears to do
        // nothing", 2026-07-26.)
        updateMockupDisplay();
        if (typeof updatePreviewPaneMockupState === "function") updatePreviewPaneMockupState();
        if (typeof refreshLivePreview === "function") refreshLivePreview();
        if (mockupStatus) {
          mockupStatus.innerHTML = '<span style="color:#3ddc84;font-size:12px;">' +
            '<i class="fas fa-check-circle"></i> Mockup already generated — showing it now.</span>';
        }
        showToast("Mockup already generated for this version — showing it.");
        _settle(null);
        return;
      }

      // Reuse existing upload if available
      if (state[uploadIdKey]) {
        var statusMsg = productId
          ? 'Generating mockup for ' + (needsMockup[0] ? needsMockup[0].name : productId) + '\u2026'
          : 'Generating ' + needsMockup.length + ' ' + variant + ' mockup(s)\u2026';
        // statusMsg embeds product.name + productId which come from
        // the operator's Printify catalog but could in theory contain
        // HTML if the operator edits a title in Printify with raw
        // tags. Escape defensively.
        mockupStatus.innerHTML = '<div class="spinner" style="display:inline-block;width:14px;height:14px;vertical-align:middle;margin-right:6px;border-width:2px;"></div> ' + escapeHtml(statusMsg);
        runMockupQueue(needsMockup, targetCache, state[uploadIdKey], variant, productId, _settle);
        return;
      }

      if (isFiltered && !state.rhefImage && !(state.hqFilterImage && state.hqFormat)) {
        // Capturing now would upload the Original canvas as the Enhanced
        // print photo. Wait for the Enhanced image instead.
        mockupStatus.innerHTML = '<span style="font-size:12px;"><i class="fas fa-hourglass-half"></i> ' +
          'Enhanced mockups appear once the Enhanced image is ready.</span>';
        _settle(null);
        return;
      }
      // For filtered mockups, temporarily render using the best available filtered image.
      // Switch the canvas to RHEF/HQ if the user is NOT already on it (e.g. still on "jpg" or
      // "raw"), capture the pixels, then restore.  If RHEF isn't available yet, fall through
      // and capture whatever is currently on the canvas.
      var prevFilter = state.editorFilter;
      if (isFiltered && state.editorFilter !== "rhef") {
        if (state.rhefImage) {
          state.editorFilter = "rhef";
          renderCanvas();
        } else if (state.hqFilterImage && state.hqFormat) {
          state.editorFilter = state.hqFormat;
          renderCanvas();
        }
      }

      var fname = "solar_" + (dateInput.value || "image") + "_" + state.wavelength + "_" + variant + ".png";
      var base64Data = getCanvasBase64();

      // Restore filter state if we temporarily changed it
      if (state.editorFilter !== prevFilter) {
        state.editorFilter = prevFilter;
        renderCanvas();
      }

      mockupStatus.innerHTML = '<div class="spinner" style="display:inline-block;width:14px;height:14px;vertical-align:middle;margin-right:6px;border-width:2px;"></div> Uploading ' + escapeHtml(variant) + (productId ? ' for this product' : ' for mockups') + ' (' + Math.round(base64Data.length / 1024) + ' KB)\u2026';

      fetchWithTimeout(API_BASE + "/api/printify/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_name: fname, contents: base64Data })
      }, 90000)
      .then(function(r) {
        if (!r.ok) return r.text().then(function(t) { throw new Error(t); });
        return r.json();
      })
      .then(function(data) {
        if (!data.id) throw new Error("No image ID returned");
        state[uploadIdKey] = data.id;
        // Also set the legacy key for backward compat
        if (!isFiltered) state.uploadedPrintifyId = data.id;
        var unmocked = PRODUCTS.filter(function(p) {
          return p.blueprintId && p.printProviderId && p.variantId && !targetCache[p.id];
        });
        if (productId) unmocked = unmocked.filter(function(p) { return p.id === productId; });
        runMockupQueue(unmocked, targetCache, data.id, variant, productId, _settle);
      })
      .catch(function(err) {
        // err.message can include server-derived strings (Printify
        // error bodies, fetch failures). Escape before innerHTML.
        mockupStatus.innerHTML = '<span style="color:var(--accent-sun);font-size:12px;"><i class="fas fa-exclamation-triangle"></i> Mockups unavailable: ' + escapeHtml(err.message) + '</span>';
        _settle(err);
      });
    }

    /**
     * Process mockup creation queue.
     * @param {Array} queue - products to mock up
     * @param {Object} targetCache - state.mockupsRaw or state.mockupsFiltered
     * @param {string} printifyImageId - uploaded image ID
     * @param {string} variant - "raw" or "filtered"
     * @param {string} [singleProductId] - If set, only one product; completion message is singular.
     */
    function runMockupQueue(queue, targetCache, printifyImageId, variant, singleProductId, onDone) {
      var total = queue.length;
      var done = 0;
      // Track whether ANY product in this batch landed. A single-
      // product run with one failure → reject; multi-product runs
      // are still considered a success as long as at least one
      // landed (the existing error toast already covers the rest).
      var anySuccess = false;
      var lastError = null;
      var _settle = (typeof onDone === "function") ? onDone : function() {};

      function createNext() {
        if (queue.length === 0) {
          var doneMsg = singleProductId
            ? '<span style="color:#3ddc84;font-size:12px;"><i class="fas fa-check-circle"></i> Mockup ready</span>'
            : '<span style="color:#3ddc84;font-size:12px;"><i class="fas fa-check-circle"></i> All ' + total + ' ' + (variant || '') + ' mockup(s) ready</span>';
          if (anySuccess) {
            mockupStatus.innerHTML = doneMsg;
          }
          updateMockupDisplay();
          if (singleProductId && typeof updatePreviewPaneMockupState === "function") updatePreviewPaneMockupState();
          _settle(anySuccess ? null : (lastError || new Error("Mockup generation failed")));
          return;
        }
        var product = queue.shift();
        done++;
        mockupStatus.innerHTML = '<div class="spinner" style="display:inline-block;width:14px;height:14px;vertical-align:middle;margin-right:6px;border-width:2px;"></div> Mockup ' + done + '/' + total + ': ' + escapeHtml(product.name) + '\u2026';

        // Use the user's currently-selected variant if they've picked one —
        // beta testers picked "Wooden Base / White hands" on the clock and
        // got back a black-base mockup because we were sending the catalog
        // default variantId (Black Base / Black) every time. Falls back to
        // product.variantId for products the user hasn't yet customised.
        var pickedVariantId = (state.selectedVariantByProduct[product.id] != null)
          ? state.selectedVariantByProduct[product.id]
          : product.variantId;
        // Defensive guard for products whose `variantId` was left null
        // (e.g. the commented-out `phone_case_pixel` entry — QA flagged
        // that buildCatalogEntryFromRequest could theoretically reach
        // this path with no resolved variant). A null variantId would
        // bubble straight to Printify as a 400 with no useful UI
        // signal — surface a polite mockupStatus error and skip the
        // attempt instead.
        if (pickedVariantId == null) {
          if (mockupStatus) {
            mockupStatus.innerHTML = '<span style="color:var(--accent-sun);font-size:12px;"><i class="fas fa-exclamation-triangle"></i> ' + escapeHtml(product.name || "this product") + " doesn't have a default variant yet — pick one via the variant picker first.</span>";
          }
          // Treat this product as failed but continue the queue so
          // multi-product batches don't stall on one bad entry.
          createNext();
          return;
        }
        var payload = {
          title: "[MOCKUP] Solar Preview — " + product.name,
          description: "Auto-generated mockup preview",
          blueprint_id: product.blueprintId,
          print_provider_id: product.printProviderId,
          variants: [{ id: pickedVariantId, price: 100, is_enabled: true }],
          print_areas: [{
            variant_ids: [pickedVariantId],
            placeholders: [{
              position: product.position || "front",
              images: [{ id: printifyImageId, x: 0.5, y: 0.5, scale: 1, angle: 0 }]
            }]
          }]
        };

        fetchWithTimeout(API_BASE + "/api/printify/product", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        }, 90000)
        .then(function(r) {
          if (!r.ok) return r.text().then(function(t) { throw new Error(t); });
          return r.json();
        })
        .then(function(prodData) {
          var images = prodData.images || [];
          if (images.length > 0) {
            targetCache[product.id] = { images: images, printifyProductId: prodData.id };
            // Also update active mockups for display
            state.mockups[product.id] = { images: images, printifyProductId: prodData.id };
            anySuccess = true;
          } else {
            // 200 OK but Printify returned no mockup images — treat as failure
            // so the button doesn't go quiet. Real example: a placeholder
            // mismatch can still come back 201-created but with images=[].
            lastError = new Error(product.name + ": Printify returned no mockup images");
          }
          renderProducts();
          if (typeof updateBuyButtonState === "function") updateBuyButtonState();
          createNext();
        })
        .catch(function(err) {
          lastError = err;
          mockupStatus.innerHTML = '<span style="color:var(--accent-sun);font-size:12px;"><i class="fas fa-exclamation-triangle"></i> ' + escapeHtml(product.name) + ': ' + escapeHtml(err.message) + '</span>';
          setTimeout(createNext, 500);
        });
      }

      createNext();
    }

    // ── Checkout flow: Buy button → create → publish → Shopify ────
    var sendHint = $("#sendHint");
    var SHOPIFY_STORE = "solar-archive.myshopify.com"; // updated at runtime from store-config
    // Beta-mode flag: when true, "Create on Shopify" becomes "Download
    // Your Design" so testers don't trigger real Printify orders.
    // NEEDS-FIX (workflow wx5fi2brl, beta-mode-default): default to
    // TRUE (fail-secure) instead of false — if /store-config 404s,
    // times out, or returns garbage at any point during the page
    // lifecycle, we now fail TOWARD the safe state (purchases blocked)
    // rather than away from it. Operator flips this off only after the
    // server explicitly tells us so.
    var BETA_MODE = true;
    // Checkout decouple (api/order_regen.py): when the server says so, a
    // buyer whose full-resolution image is still rendering can go straight
    // to Shopify on the preview; the print is rebuilt from the editor
    // recipe after payment. Off until /store-config says otherwise.
    var CHECKOUT_DECOUPLE = false;
    // Whether /store-config has given a definitive answer yet. The visible
    // BETA badge/banner waits for this, so it never flashes on a cold-start
    // visit before the backend confirms the mode. Purchases still stay
    // fail-secure-locked meanwhile (that gate keys off BETA_MODE, not this).
    var betaConfirmed = false;

    // Fetch store config on load — with RETRIES. The backend is scale-to-zero
    // (Fly), so on a cold visit the first fetch can outrun its own timeout
    // while the machine wakes (~24s). BETA_MODE defaults fail-secure (true),
    // so a one-shot fetch that times out would leave the store stuck in beta
    // (purchases disabled) until a manual reload. Retry every 5s (30s timeout
    // each) until the server gives a definitive answer, so beta flips off as
    // soon as the backend is up.
    function loadStoreConfig(attempt) {
      attempt = attempt || 1;
      fetchWithTimeout(API_BASE + "/api/printify/store-config", {}, 30000)
        .then(function(r) { return r.ok ? r.json() : null; })
        .then(function(data) {
          if (data && data.shopify_store_domain) {
            SHOPIFY_STORE = data.shopify_store_domain;
          }
          if (data && typeof data.checkout_decouple !== "undefined") {
            CHECKOUT_DECOUPLE = !!data.checkout_decouple;
          }
          if (data && typeof data.beta_mode !== "undefined") {
            BETA_MODE = !!data.beta_mode;
            betaConfirmed = true;  // definitive — the badge may now show
            if (typeof updateBuyButtonState === "function") updateBuyButtonState();
            if (typeof _applyBetaModeUI === "function") _applyBetaModeUI();
            // Repaint the CTA label for the now-known mode — _applyBetaModeUI
            // early-returns when beta is off, so it can't undo the fail-secure
            // beta label it painted before the answer arrived.
            if (typeof _syncBuyLabel === "function") _syncBuyLabel();
            if (typeof renderProducts === "function") renderProducts();
            return;  // definitive answer — stop retrying
          }
          // No usable payload (null / garbage) → keep retrying while waking.
          if (attempt < 10) setTimeout(function () { loadStoreConfig(attempt + 1); }, 5000);
        })
        .catch(function () {
          // Timeout / network error → keep fail-secure UI, but keep trying so
          // beta doesn't stay stuck ON after a cold-start wake.
          if (typeof updateBuyButtonState === "function") updateBuyButtonState();
          if (typeof _applyBetaModeUI === "function") _applyBetaModeUI();
          if (attempt < 10) setTimeout(function () { loadStoreConfig(attempt + 1); }, 5000);
        });
    }
    loadStoreConfig();

    function updateSendToPrintifyButton() {
      // Re-render product cards and Select this product buttons when HQ state changes
      renderProducts();
      if (state.hqReady) {
        sendHint.textContent = "★ HQ print pipeline ready — pick a product and an image to start.";
        sendHint.style.color = "var(--accent-cool)";
      } else if (state.hqTaskId) {
        sendHint.textContent = "Pick a product to start — HQ rendering is warming up in the background.";
        sendHint.style.color = "var(--accent-sun)";
      } else if (state.originalImage) {
        // Image loaded, no HQ yet: the product cards + their "Pick a
        // variant" buttons are self-explanatory, so no redundant hint.
        sendHint.textContent = "";
      } else {
        // Cold-load on step "product": Phase B Printify mockups are the
        // photoreal preview surface, no user image required. Clear the
        // legacy "Select a date" hint so it doesn't read as a gate.
        sendHint.textContent = "";
        sendHint.style.color = "var(--text-dim)";
      }
    }

    // LAUNCH-BLOCKER fix (workflow wx5fi2brl, checkout-double-click-no-
    // idempotency): module-level flag prevents Buy → doCheckout firing
    // twice if the user double-taps the button or hits Enter on the
    // confirm modal before the modal-close animation runs. Without
    // this, two Printify products + two Shopify listings get created
    // per "click" — possible double-charge in worst case.
    var _checkoutInFlight = false;
    // Funnel: the buyer opened the Shopify checkout. Delegated, because the
    // Complete Purchase link is rebuilt in place when a slow publish lands.
    ["click", "auxclick"].forEach(function (evName) {
      document.addEventListener(evName, function (ev) {
        var t = ev.target;
        if (t && t.closest && t.closest("#ckShopifyCta")) recordFunnelStep("checkout_opened");
      }, true);
    });
    function startCheckout(product, mockupSkipped) {
      if (_checkoutInFlight) {
        showToast("Checkout already in progress — sit tight.", "info");
        return;
      }
      if (!state.originalImage) {
        showInfo("No Image", "Pick an image from the gallery (or use the date picker) first.");
        return;
      }
      if (!product.blueprintId || !product.printProviderId) {
        showInfo("Product Not Ready", "This product's print details are still being resolved. Please wait a moment and try again.");
        return;
      }
      // Conversion signal: a finalized buy click.
      recordStatEvent(product.id, "buy");
      recordFunnelStep("buy_pressed");

      // Warm vibe cards print from their pre-warmed HQ; custom/birthday
      // dates get a full-resolution, time-integrated render produced at
      // checkout (the editor showed a faster single-frame preview). Either
      // way the user's edits are composited on before upload.
      var _isWarmVibe = !!(state.activeVibeSlug && state.activeVibeSlug !== "birthday");
      var hqNote = state._ckDecoupleRecipe
        ? "Your preview is ready now. We are preparing the full-resolution telescope image for print, with your edits applied, before your order goes to production."
        : (_isWarmVibe && state.hqReady)
        ? "Your print uses the full NASA/SDO HQ image with your edits applied."
        : "We prepare a full-resolution print of your image while you check out — this can take a minute, and we'll fall back to the best available image if needed so your order still goes through.";
      // B3 soft-gate: buying without having generated a photorealistic
      // mockup is allowed — say plainly what will be printed.
      var mockNote = mockupSkipped
        ? "<br><br>Heads up: you haven't previewed a photorealistic product mockup. We print exactly the image shown in the editor — use <strong>Generate real mockup</strong> first if you'd like to see the finished product."
        : "";

      showModal(
        "Set up your " + escapeHtml(product.name),
        "<strong>Nothing is charged yet.</strong> We'll prepare your custom <strong>" + escapeHtml(product.name) + "</strong> and hand you a secure Shopify checkout link with your size and color already locked in; you pay there, not here. " +
          "The checkout page's web address will show our Shopify store name rather than myheliogram.com; that's expected, it's Shopify's own secure checkout, not a different site.<br><br>" +
          hqNote + mockNote +
          // Delivery window = production 2–7 + US transit 3–6 business
          // days; keep in sync with /shipping and the trust bar.
          "<br><br><small>Made to order — US orders typically arrive in 5–13 business days.</small>",
        function() {
          // LAUNCH-BLOCKER fix: set _checkoutInFlight HERE (inside the
          // confirm callback), not in startCheckout — so Cancel doesn't
          // strand the latch in the "true" state.
          _checkoutInFlight = true;
          // beforeunload warning so closing the tab mid-checkout (which
          // would orphan the Printify product create) prompts a
          // confirm (persona-sweep finding). The "" return value asks
          // the browser to use its standard "Leave site?" prompt —
          // browsers refuse to display custom strings these days.
          window._saCheckoutBeforeUnload = function (e) {
            e.preventDefault();
            e.returnValue = "";
            return "";
          };
          window.addEventListener("beforeunload", window._saCheckoutBeforeUnload);
          // Kick off the checkout and keep the modal open with a spinner on
          // the Create button until the status list below has rendered and
          // scrolled into view. That way the user sees a continuous "I'm
          // working on it" signal from button-press → modal spinner →
          // status-list progress, with no blank moment in between.
          doCheckout(product);
          return new Promise(function(resolve) {
            // A hold long enough for checkoutProgress to scroll into view
            // and ckStep1's spinner to start animating before this modal
            // closes. Plain setTimeout, not requestAnimationFrame — rAF is
            // suspended indefinitely on a backgrounded/hidden tab (a real
            // user can plausibly switch away right after tapping Buy,
            // especially on mobile), which left this exact modal stuck
            // open — disabled button reading "Preparing your print…" —
            // while the checkout it was guarding finished successfully and
            // rendered a live, ready-to-pay Shopify link UNREACHABLE
            // underneath it. setTimeout still fires (throttled, not
            // frozen) in a hidden tab, and showModal's own 8s failsafe
            // (see closeOnce there) is the second line of defense.
            setTimeout(resolve, 650);
          });
        },
        "Continue to checkout",
        "Preparing your print\u2026"
      );
    }

    function doCheckout(product) {
      // Show checkout progress
      checkoutProgress.classList.remove("hidden");
      // Customer-language step copy (launch review B2): this reads as
      // "we're preparing your print", not an internal publish pipeline.
      // Step IDs + mechanics unchanged.
      checkoutProgress.innerHTML =
        '<div style="font-weight:600;margin-bottom:12px;font-size:1rem;">' +
          '<i class="fas fa-shopping-cart"></i> Preparing your ' + escapeHtml(product.name) + '…' +
        '</div>' +
        '<div class="checkout-step active" id="ckStep1">' +
          '<i class="fas fa-spinner fa-spin"></i> <span>Preparing your print file…</span>' +
        '</div>' +
        '<div class="checkout-step" id="ckStep2">' +
          '<i class="fas fa-circle" style="font-size:6px;"></i> <span>Setting up your product</span>' +
        '</div>' +
        '<div class="checkout-step" id="ckStep3">' +
          '<i class="fas fa-circle" style="font-size:6px;"></i> <span>Connecting to secure checkout</span>' +
        '</div>' +
        '<div class="checkout-step" id="ckStep4">' +
          '<i class="fas fa-circle" style="font-size:6px;"></i> <span>Getting your checkout link</span>' +
        '</div>' +
        // Escape hatch, revealed by pollShopifyUrl after ~45s of waiting.
        // Printify's publish-to-Shopify sync is genuinely asynchronous and
        // can take minutes; the poll already has a 4-minute budget and an
        // automatic fallback, but until it fires the buyer is looking at a
        // panel that cannot be distinguished from a frozen one. The gift-
        // novice run (persona panel, 2026-08-18) sat here re-clicking for
        // several minutes and left believing the site was broken. This
        // gives them somewhere to go without abandoning the purchase.
        '<div class="checkout-escape hidden" id="ckEscape">' +
          '<span>Taking longer than usual. Your product is still being created — ' +
          'you can keep waiting, or open the shop and find it there in a few minutes.</span> ' +
          '<a id="ckEscapeLink" href="https://' + SHOPIFY_STORE + '/collections/all" ' +
          'target="_blank" rel="noopener">Open the shop</a>' +
        '</div>';

      // Scroll checkout progress into view
      _scrollToEl(checkoutProgress, "center");

      // Disable all buy buttons during checkout
      productGrid.querySelectorAll(".product-buy-btn").forEach(function(btn) { btn.disabled = true; });

      var dateStr = dateInput.value || "custom";
      var wlStr = state.wavelength + "Å";
      // " · " separates wavelength, date and product; the server reads the
      // last part as the Shopify product type. No em dashes in buyer text.
      var title = "Solar " + wlStr + " · " + dateStr + " · " + product.name.replace(/ \u2014 /g, ", ");
      var fname = "solar_" + dateStr + "_" + state.wavelength + "_hq.png";

      // Resolve the print file. Preferred path: the server composites it
      // from parameters and we send a URL (a few hundred bytes). Fallback:
      // the browser composites and uploads base64, as before.
      // Decoupled: upload the editor preview as a placeholder now; the server
      // swaps in the full-resolution print after payment (order_regen.py).
      var decoupleRecipe = state._ckDecoupleRecipe || null;
      var printSource = decoupleRecipe
        ? Promise.resolve().then(getCanvasBase64).then(function (b64) { return { base64: b64 }; })
        : _resolveCheckoutPrintSource(dateStr);
      printSource.then(function(src) {
        var base64Data = src && src.base64;
        var printUrl = src && src.url;
        var step1 = document.getElementById("ckStep1");
        if (step1) {
          step1.querySelector("span").textContent = decoupleRecipe
            ? "Saving your design for the full-resolution print…"
            : printUrl
            ? "Print file ready on the server — no upload needed"
            : "Uploading your print file (" + Math.round((base64Data || "").length / 1024) + " KB)…";
        }

        // Only the variant actually being ordered. Enabling every filtered
        // variant made Printify render a mockup per variant (dozens), which
        // multiplied backend load and slowed/failed the very render the buyer
        // was waiting on. The buyer already picked their size in the variant
        // panel; the Shopify product is one-off per order anyway.
        var ckSelectedId = state.selectedVariantByProduct[product.id] || product.variantId;
        var ckVariantIds = [ckSelectedId];

        return fetchWithTimeout(API_BASE + "/api/printify/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            image_base64: printUrl ? undefined : base64Data,
            image_url: printUrl || undefined,
            file_name: fname,
            title: title,
            description: "Custom " + wlStr + " solar image from " + dateStr + ", printed on " + product.name + ". Created with My Heliogram.",
            blueprint_id: product.blueprintId,
            print_provider_id: product.printProviderId,
            variant_ids: ckVariantIds,
            price: product.checkoutPrice,
            position: product.position || "front",
            tags: ["solar-archive", "custom", "sun", wlStr, product.name.toLowerCase()]
              .concat(decoupleRecipe ? ["hq-pending"] : []),
            decouple_recipe: decoupleRecipe || undefined
          })
          // NEEDS-FIX (workflow wx5fi2brl, checkout-timeout-mismatch):
          // bumped 180000 → 300000 to outlast the worst-case server
          // chain (Printify upload + product create + Shopify publish
          // can stack to ~4 min under load). Better the user sees a
          // long-running spinner than a false-positive timeout error
          // that creates two products on the next retry.
        }, 300000)
        .then(function(r) {
          if (!r.ok) return r.text().then(function(t) { throw new Error(t); });
          return r.json();
        })
        .then(function(data) {
          if (!data.printify_product_id) throw new Error("No product ID returned");
          var vcMsg = data.variant_count ? " (" + data.variant_count + " variants)" : "";
          _ckLastProductId = data.printify_product_id;
          markCheckoutStep("ckStep1", "done", "Print file uploaded");
          markCheckoutStep("ckStep2", "done", "Product set up" + vcMsg);
          markCheckoutStep("ckStep3", "done", "Connected to secure checkout");
          markCheckoutStep("ckStep4", "active", "Getting your checkout link…");
          return pollShopifyUrl(data.printify_product_id, ckSelectedId);
        })
        .then(function(shopifyResult) {
          // pollShopifyUrl resolves { url, source }; tolerate a legacy
          // bare-string resolve too. Only the storefront-api cart-permalink
          // actually pre-selects the buyer's chosen variant — the product-page
          // fallback lands them on the shop default, so don't promise a
          // pre-selection that didn't happen.
          var shopifyUrl = (shopifyResult && shopifyResult.url) ? shopifyResult.url : shopifyResult;
          var variantPreselected = !!(shopifyResult && shopifyResult.source === "storefront-api");
          var timedOut = !!(shopifyResult && shopifyResult.timedOut);
          var reassurance = timedOut
            ? 'Your product was created and is still publishing to Shopify — it can take a few minutes to go live. Open the store below; if it isn’t there yet, check back shortly.'
            : (variantPreselected
                ? 'Your variant is pre-selected — just complete checkout on Shopify to receive your custom print.'
                : 'Choose your size and options on the Shopify page, then complete checkout to receive your custom print.');
          markCheckoutStep("ckStep4", "done", timedOut ? "Still finishing up…" : "Checkout link ready!");
          recordFunnelStep("checkout_ready");
          checkoutProgress.innerHTML +=
            '<div style="margin-top:16px;">' +
              '<div style="font-size:48px;margin-bottom:8px;" id="ckDoneEmoji">' + (timedOut ? '⏳' : '🎉') + '</div>' +
              '<div style="color:#3ddc84;font-weight:600;margin-bottom:8px;" id="ckDoneHeadline">' + (timedOut ? 'Almost there — your product is still going live' : 'Ready for secure checkout!') + '</div>' +
              '<p style="color:var(--text-secondary);font-size:13px;margin-bottom:14px;" id="ckReassurance">' +
                reassurance +
              '</p>' +
              '<a href="' + escapeHtml(shopifyUrl) + '" target="_blank" rel="noopener" class="btn-shopify-checkout" id="ckShopifyCta">' +
                '<i class="fab fa-shopify"></i>' + (timedOut ? ' Browse the store' : ' Complete Purchase on Shopify') +
              '</a>' +
              '<div style="margin-top:10px;">' +
                '<button class="edit-btn" onclick="document.getElementById(\'checkoutProgress\').classList.add(\'hidden\');" style="margin:0 auto;">' +
                  '<i class="fas fa-times"></i> Dismiss' +
                '</button>' +
              '</div>' +
            '</div>';
          // The ready toast must only promise a button that exists (beta
          // persona 2026-08-09: timed-out card said "Browse the store"
          // while the toast said "click Complete Purchase" — a dead end).
          if (timedOut) {
            showToast("Your product is still publishing — this page will update when checkout is ready.");
            // Self-heal: publishing almost always completes shortly after
            // the poll budget. Keep checking quietly and upgrade the card
            // in place the moment the real checkout link exists.
            _armCheckoutUpgradePoll(ckSelectedId);
          } else {
            showToast("Your product is ready — click Complete Purchase on Shopify to pay.");
          }
          // Auto-redirect removed: beta testers reported the previous 1.5s
          // redirect felt "instant" and hid the completed status indicator.
          // The user now clicks the prominent Complete Purchase button when
          // they're ready, keeping the flow under their control.
        });
      })
      .catch(function(err) {
        var msg = err.message || String(err);
        // Try to parse JSON error from backend
        try { msg = JSON.parse(msg).detail || msg; } catch(_e) {}
        var lower = msg.toLowerCase();
        // displayMsg is what the DOM/toast show: never the raw backend
        // body (it can be arbitrary text, or HTML off a 502/504 proxy
        // page, and was going straight into innerHTML before this fix).
        // `msg` itself stays the real detail for the Sentry/GA beacons
        // below, truncated there same as always.
        var displayMsg;
        if (err && err.code) {
          displayMsg = buyerMessage(err.code);   // MH-16 envelope
        } else if (lower.includes("rate limit") || lower.includes("429")) {
          displayMsg = "Rate limit exceeded. Please wait a few minutes and try again.";
        } else if (lower.includes("failed to fetch") || lower.includes("networkerror")) {
          displayMsg = "Network error. Please check your internet connection and try again.";
        } else {
          displayMsg = "Checkout hit a snag on our end. Nothing was charged; try again in a minute.";
        }
        checkoutProgress.innerHTML +=
          '<div style="margin-top:14px;color:var(--accent-flare);">' +
            '<i class="fas fa-exclamation-triangle"></i> ' + escapeHtml(displayMsg) +
            '<br><button class="edit-btn" style="margin-top:8px;" ' +
              'onclick="document.getElementById(\'checkoutProgress\').classList.add(\'hidden\');">' +
              '<i class="fas fa-times"></i> Dismiss</button>' +
          '</div>';
        showToast("Checkout failed: " + displayMsg, "error");
        recordFunnelStep("checkout_failed");
        // NEEDS-FIX (workflow wx5fi2brl, checkout-failure-observability):
        // beacon the failure to Sentry (when configured) so we can spot
        // outages or systemic Printify / Shopify errors quickly. Also
        // emit a GA event so the conversion funnel reflects the drop.
        try {
          if (window.Sentry && window.Sentry.captureMessage) {
            window.Sentry.captureMessage("checkout-failure: " + msg.slice(0, 200), "error");
          }
          if (window.gtag) {
            window.gtag("event", "checkout_failure", {
              event_category: "commerce",
              product_id: (typeof product !== "undefined" && product && product.id) || "",
              error: msg.slice(0, 100),
            });
          }
        } catch (_e) {}
      })
      .finally(function() {
        // Clear the idempotency latch so a follow-up attempt is allowed.
        _checkoutInFlight = false;
        // Release the beforeunload guard (counterpart to the addListener
        // inside the confirm callback above).
        try {
          if (window._saCheckoutBeforeUnload) {
            window.removeEventListener("beforeunload", window._saCheckoutBeforeUnload);
            window._saCheckoutBeforeUnload = null;
          }
        } catch (_e) {}
        // Re-enable buy buttons
        productGrid.querySelectorAll(".product-buy-btn").forEach(function(btn) {
          var pid = btn.dataset.productId;
          var prod = PRODUCTS.find(function(p) { return p.id === pid; });
          if (prod && state.originalImage && prod.blueprintId && prod.printProviderId) {
            btn.disabled = false;
          }
        });
      });
    }

    /**
     * Get a base64 PNG for Printify upload.
     * If HQ is ready: load HQ image, render canvas with current edits on top, export.
     * If HQ is still generating: wait for it (polling hqCache), then do same.
     * If no HQ task: just export the current canvas (Helioviewer preview + edits).
     */
    // Silently render (once) the multi-frame, time-integrated HQ for the
    // active custom date and resolve its URL. The editor only ever shows the
    // FAST single-frame HQ; this is the higher-SNR "stacked" render used for
    // the actual print. Cached per date+time+wl so a repeat checkout doesn't
    // re-render. Resolves null on failure so checkout can fall back. Progress
    // is surfaced on the checkout step-1 line while it renders.
    var _integratedHqCache = {};              // cacheKey -> { url } | { promise }
    var _INTEGRATED_HQ_DEADLINE_MS = 240000;  // ~4 min client cap, then fall back
    function _ensureIntegratedHqUrl(dateStr) {
      var wl = state.wavelength;
      var t = _solarTimeValue();
      var look = _printLook();
      var cacheKey = dateStr + "T" + t + "_" + wl + "_" + look;
      var entry = _integratedHqCache[cacheKey];
      if (entry && entry.url) return Promise.resolve(entry.url);
      if (entry && entry.promise) {
        // Pre-warm already running (started at editor-open). Surface progress
        // for a checkout caller; no-ops harmlessly if called before checkout.
        markCheckoutStep("ckStep1", "active", "Rendering the print-quality image (time-integrated)…");
        return entry.promise;
      }

      markCheckoutStep("ckStep1", "active", "Rendering the print-quality image (time-integrated)…");
      var work = postJSON(API_BASE + "/api/generate", {
        date: dateStr,
        time: t,
        wavelength: wl,
        mission: "SDO",
        detector: "AIA",
        format: look,
        integrate: true
      }, 180000).then(function (res) {
        if (!res.task_id || !res.status_url) throw new Error("integrated HQ task failed to start");
        return pollStatus(API_BASE + res.status_url, function (data) {
          _recordQueueDepth(data);
          if (data.status === "queued") {
            markCheckoutStep("ckStep1", "active", "Print-quality render queued…");
          } else if (data.status === "started" || data.status === "processing") {
            markCheckoutStep("ckStep1", "active", "Rendering the print-quality image (time-integrated)…");
          }
        });
      }).then(function (result) {
        if (result.status === "completed" && result.image_url) {
          // Option A: composite onto the 4096 lossless-WebP print source
          // (derived from the render's PNG url), not the PNG. loadImage
          // decodes WebP fine; _loadHqAndExport falls back to the canvas if
          // it can't load (e.g. a date rendered before Stage 1 shipped).
          var _src = result.image_url.replace(/\.png$/i, "_hq4096.webp");
          return _src.charAt(0) === "/" ? API_BASE + _src : _src;
        }
        throw new Error(result.message || "integrated HQ generation failed");
      });

      // Race the render against a client-side deadline so a stuck/slow
      // backend can't strand checkout — on timeout we fall back to the
      // editor HQ / canvas. The backend task keeps running and caches its
      // PNG, so a later checkout retry can still pick up the finished render.
      var timeout = new Promise(function (resolve) {
        setTimeout(function () { resolve(null); }, _INTEGRATED_HQ_DEADLINE_MS);
      });

      var p = Promise.race([work, timeout]).then(function (url) {
        if (url) { _integratedHqCache[cacheKey] = { url: url }; return url; }
        // Timed out — drop the cached promise so a retry can re-attempt.
        delete _integratedHqCache[cacheKey];
        console.warn("[checkout] time-integrated HQ timed out; falling back.");
        return null;
      }).catch(function (err) {
        // Drop the failed promise so a later retry can re-attempt; resolve
        // null so the checkout caller falls back to the editor HQ / canvas.
        delete _integratedHqCache[cacheKey];
        console.warn("[checkout] time-integrated HQ unavailable, falling back:", (err && err.message) || err);
        return null;
      });
      _integratedHqCache[cacheKey] = { promise: p };
      return p;
    }

    // Pre-warm the time-integrated print render EARLY — the moment the user
    // opens the editor with a product (buy intent) — so it's already cached by
    // the time they reach checkout and there's no second wait. Only custom /
    // birthday dates need it (warm vibes ship a pre-warmed HQ, used directly).
    // Fire-and-forget: _ensureIntegratedHqUrl caches per date+time+wl, queues
    // behind the fast single-frame HQ on the backend's heavy-render semaphore,
    // and swallows errors. Its markCheckoutStep calls no-op while the checkout
    // UI isn't mounted, so running this during editing is safe.
    function _prewarmIntegratedHq() {
      try {
        if (state.activeVibeSlug && state.activeVibeSlug !== "birthday") return; // warm vibe → skip
        var dateStr = (typeof dateInput !== "undefined" && dateInput && dateInput.value) ? dateInput.value : "";
        if (!dateStr || !state.wavelength) return;
        _ensureIntegratedHqUrl(dateStr);  // result cached; ignore the promise here
      } catch (_e) {}
    }

    // Resolve the image to upload at checkout, compositing the user's edits
    // on top. Warm vibe cards already ship a genuine pre-warmed HQ
    // (rhef_full), so use that directly. Custom / birthday dates silently
    // render the multi-frame time-integrated print and composite onto THAT —
    // the editor showed only the fast single-frame version. Every branch
    // falls back to the current canvas if the HQ can't be produced/loaded.
    // Edit parameters the server-side compositor needs. Names match the
    // editor's own state so there's no translation layer to drift.
    function _printParams() {
      var product = _currentSelectedProductObj();
      var ar = (typeof getEffectiveAspectRatio === "function" && product)
        ? getEffectiveAspectRatio(product) : null;
      return {
        productId: state.selectedProduct || null,
        printShape: (product && product.printShape) || null,
        aspectRatio: (ar && ar.w && ar.h) ? { w: ar.w, h: ar.h } : null,
        cropZoom: state.cropZoom,
        panX: state.panX, panY: state.panY,
        rotation: state.rotation || 0,
        flipH: !!state.flipH, flipV: !!state.flipV,
        brightness: state.brightness || 0,
        contrast: state.contrast || 0,
        saturation: (state.saturation == null ? 100 : state.saturation),
        hue: state.hue || 0,
        inverted: !!state.inverted,
        vignette: state.vignette || 0,
        vignetteWidth: state.vignetteWidth || 0,
        vignetteFade: state.vignetteFade || "transparent",
        vignetteFadeColor: state.vignetteFadeColor || null,
        vignetteModeR: state._vignetteModeR, vignetteModeG: state._vignetteModeG,
        vignetteModeB: state._vignetteModeB,
        cropEdgeFeatherX: state.cropEdgeFeatherX || 0,
        cropEdgeFeatherY: state.cropEdgeFeatherY || 0,
        background: state.background || null,
        // Flags that force the browser path (server refuses them).
        textOverlay: (state.textOverlay && state.textOverlay.text) ? true : null,
        timestampStamp: state.timestampStamp ? true : null,
        dualPanel: !!(product && product.dualPanel) || null,
        clockNumbers: state.clockNumbers ? true : null,
      };
    }

    // Ask the server to build the print file from parameters. Resolves to a
    // URL string on success, or null to mean "use the browser path" — every
    // failure mode (unsupported params, missing source, compose error,
    // network) resolves null rather than rejecting, so checkout degrades to
    // the pre-2026-08-09 behaviour instead of breaking.
    function _serverComposePrintFile(sourceUrl) {
      try {
        var params = _printParams();
        if (params.textOverlay || params.timestampStamp || params.dualPanel || params.clockNumbers) {
          return Promise.resolve(null);
        }
        return postJSON(API_BASE + "/api/print_file",
                        { source_url: sourceUrl, params: params }, 120000)
          .then(function (r) {
            if (r && r.supported && r.url) {
              markCheckoutStep("ckStep1", "done", "Print file prepared on the server");
              return r.url;
            }
            return null;
          })
          .catch(function () { return null; });
      } catch (_e) {
        return Promise.resolve(null);
      }
    }

    // Print source for checkout: {url} when the server composited it,
    // {base64} when the browser had to. Always resolves.
    function _resolveCheckoutPrintSource(dateStr) {
      var isWarmVibe = !!(state.activeVibeSlug && state.activeVibeSlug !== "birthday");
      var sourcePromise = (isWarmVibe && state.hqReady && state.hqImageUrl && _printLook() === "rhef")
        ? Promise.resolve(state.hqImageUrl)
        : _ensureIntegratedHqUrl(dateStr);
      return sourcePromise.then(function (srcUrl) {
        if (!srcUrl) return null;
        return _serverComposePrintFile(srcUrl);
      }).then(function (composedUrl) {
        if (composedUrl) return { url: composedUrl };
        return _getCheckoutImageBase64(dateStr).then(function (b64) { return { base64: b64 }; });
      }).catch(function () {
        return _getCheckoutImageBase64(dateStr).then(function (b64) { return { base64: b64 }; });
      });
    }

    function _getCheckoutImageBase64(dateStr) {
      var isWarmVibe = !!(state.activeVibeSlug && state.activeVibeSlug !== "birthday");
      var enhanced = _printLook() === "rhef";
      if (enhanced && isWarmVibe && state.hqReady && state.hqImageUrl) {
        return _loadHqAndExport(state.hqImageUrl);
      }
      return _ensureIntegratedHqUrl(dateStr).then(function (integratedUrl) {
        if (integratedUrl) {
          markCheckoutStep("ckStep1", "active", "Compositing your edits onto the print-quality image…");
          return _loadHqAndExport(integratedUrl);
        }
        // Integrated render unavailable (VSO down / timeout) — fall back to
        // the best image we already have so checkout still completes, and
        // say so rather than silently shipping a lesser print.
        markCheckoutStep("ckStep1", "active", "Full-quality render unavailable — using the best available image…");
        if (enhanced && state.hqReady && state.hqImageUrl) return _loadHqAndExport(state.hqImageUrl);
        return getCanvasBase64();
      });
    }

    /**
     * Load the HQ image URL into a temp canvas, apply all current user edits
     * (brightness, contrast, saturation, vignette, text overlay, crop etc.),
     * and export as base64 PNG.
     */
    function _loadHqAndExport(hqUrl) {
      return loadImage(hqUrl).then(function(hqImg) {
        // Draw the loaded HQ image through the tier renderCanvas ACTUALLY
        // draws (hq_rhef → state.hqFilterImage), not by swapping
        // state.originalImage. renderCanvas resolves the drawn pixels from
        // state.editorFilter; originalImage only sets the reference frame /
        // pan space. Swapping originalImage alone therefore exported the
        // OLD tier's pixels (single-frame HQ, or the low-res preview) and
        // silently discarded this HQ image — it only happened to work for
        // vibe cards, whose tier images already equal their HQ image.
        // Keeping originalImage unchanged also preserves the crop/pan/zoom
        // coordinate space exactly as the editor showed it.
        var prevFmt = state.editorFilter;
        var prevHqImg = state.hqFilterImage;
        var prevHqFormat = state.hqFormat;
        var prevRawImg = state.rawBackendImage;
        if (_printLook() === "raw") {
          // Original print: draw the HQ Original through the raw tier.
          state.rawBackendImage = hqImg;
          state.editorFilter = "raw";
        } else {
          state.hqFilterImage = hqImg;
          state.hqFormat = "rhef";
          state.editorFilter = "hq_rhef";
        }
        var b64;
        try {
          b64 = getCanvasBase64();   // sets _fullResRender + renders internally
        } finally {
          // Restore: user keeps editing the preview canvas at its own tier.
          state.editorFilter = prevFmt;
          state.hqFilterImage = prevHqImg;
          state.hqFormat = prevHqFormat;
          state.rawBackendImage = prevRawImg;
          renderCanvas();
        }
        return b64;
      }).catch(function() {
        // If HQ can't be loaded (CORS etc), fall back to current canvas
        return getCanvasBase64();
      });
    }

    function markCheckoutStep(stepId, status, text) {
      var el = document.getElementById(stepId);
      if (!el) return;
      el.className = "checkout-step " + status;
      var icon = el.querySelector("i");
      var span = el.querySelector("span");
      if (status === "done") {
        icon.className = "fas fa-check-circle";
        icon.style.fontSize = "";
      } else if (status === "active") {
        icon.className = "fas fa-spinner fa-spin";
        icon.style.fontSize = "";
      }
      if (span && text) span.textContent = text;
    }

    // Set at checkout time; used by the timed-out card's self-heal poll.
    var _ckLastProductId = null;
    var _ckUpgradeTimer = null;
    function _armCheckoutUpgradePoll(variantIdForCheckout) {
      // After pollShopifyUrl gives up, Shopify publishing usually lands a
      // minute or two later. Quietly re-check and upgrade the success card
      // in place, so the buyer who waited never dead-ends on "Browse the
      // store" (beta persona 2026-08-09). Bounded: 6 more minutes.
      clearTimeout(_ckUpgradeTimer);
      var productId = _ckLastProductId;
      if (!productId) return;
      var deadline = Date.now() + 6 * 60000;
      function _tick() {
        if (Date.now() > deadline) return;
        var cta = document.getElementById("ckShopifyCta");
        if (!cta) return; // card dismissed / replaced — stop quietly
        fetchWithTimeout(API_BASE + "/api/printify/product/" + productId +
            "/cart_url?variant_id=" + encodeURIComponent(variantIdForCheckout || "") +
            _cartAttributionQuery(), {}, 15000)
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (d && d.status === "ready" && d.cart_url) {
              var cta2 = document.getElementById("ckShopifyCta");
              if (!cta2) return;
              cta2.href = d.cart_url;
              cta2.innerHTML = '<i class="fab fa-shopify"></i> Complete Purchase on Shopify';
              var head = document.getElementById("ckDoneHeadline");
              if (head) head.textContent = "Ready for secure checkout!";
              var emo = document.getElementById("ckDoneEmoji");
              if (emo) emo.textContent = "🎉";
              var rea = document.getElementById("ckReassurance");
              if (rea) rea.textContent = (d.source === "storefront-api")
                ? "Your variant is pre-selected — just complete checkout on Shopify to receive your custom print."
                : "Choose your size and options on the Shopify page, then complete checkout.";
              showToast("Checkout is ready — click Complete Purchase on Shopify to pay.");
              return; // done, stop polling
            }
            _ckUpgradeTimer = setTimeout(_tick, 10000);
          })
          .catch(function () { _ckUpgradeTimer = setTimeout(_tick, 15000); });
      }
      _ckUpgradeTimer = setTimeout(_tick, 8000);
    }

    // Where this buyer came from, read once at page load: utm_* from the
    // landing URL, and a coarse "door". Sent to cart_url, which turns it into
    // Shopify's ref and cart attributes (shown on the order). The look and
    // the UTC moment ride along for line item properties, which the server
    // sends only when enabled. Any failure yields "" and a plain link.
    var _landingAttribution = (function () {
      var out = {};
      try {
        var q = new URLSearchParams(location.search);
        ["utm_source", "utm_medium", "utm_campaign"].forEach(function (k) {
          var v = q.get(k);
          if (v) out[k] = v.slice(0, 64);
        });
        var ref = "";
        try { ref = document.referrer ? new URL(document.referrer).hostname : ""; } catch (_e) {}
        if (q.get("d") && q.get("wl")) out.door = "film";
        else if (/(^|\.)shop\.myheliogram\.com$|myshopify\.com$/.test(ref)) out.door = "shopify";
        else if (/(^|\.)gilly\.space$/.test(ref)) out.door = "gilly-space";
        else if (/(^|\.)myheliogram\.com$/.test(ref)) out.door = "site";
        else if (ref) out.door = "referral";
        else out.door = "direct";
      } catch (_e) {}
      return out;
    })();
    function _cartAttributionQuery() {
      try {
        var p = Object.assign({}, _landingAttribution);
        if (state && state.editorFilter) p.look = /rhef/.test(state.editorFilter) ? "rhef" : "raw";
        if (typeof _userTouchedTime !== "undefined" && _userTouchedTime) p.moment = _solarTimeValue();
        var parts = [];
        Object.keys(p).forEach(function (k) {
          if (p[k]) parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(p[k]));
        });
        return parts.length ? "&" + parts.join("&") : "";
      } catch (_e) { return ""; }
    }

    function pollShopifyUrl(printifyProductId, variantIdForCheckout) {
      // Printify's publish -> Shopify sync is async and can take several
      // MINUTES (observed ~5 min for an all-over-print product), not seconds.
      // The old 90s window bailed to a generic /collections/all link before the
      // real product URL was ready, stranding the buyer. Poll on a time budget
      // with a gentle backoff: fast (3s) for the first 30s so quick syncs feel
      // snappy, then 7s to limit backend load over the long tail.
      var attempt = 0;
      var deadline = Date.now() + 240000;  // ~4 min total budget

      return new Promise(function(resolve, reject) {
        function tick() {
          attempt++;
          if (Date.now() > deadline) {
            // Sync still not done — return the store link plus a flag so the
            // caller can honestly say the product is still finalizing rather
            // than claiming it's live.
            resolve({ url: "https://" + SHOPIFY_STORE + "/collections/all", source: "fallback-product-page", timedOut: true });
            return;
          }

          // Prefer the Storefront-API cart-permalink (one-tap from
          // here to checkout) over the product page (two extra taps).
          // The cart_url endpoint falls back to the product-page URL
          // when SHOPIFY_STOREFRONT_ACCESS_TOKEN isn't configured or
          // the variant lookup misses, so the flow keeps working
          // either way. variantIdForCheckout was captured by
          // buyClicked alongside printifyProductId.
          var _vid = (typeof variantIdForCheckout !== "undefined")
            ? variantIdForCheckout
            : (state && state.selectedVariantByProduct && state.selectedProduct
                ? state.selectedVariantByProduct[state.selectedProduct]
                : null);
          var _cartEndpoint = _vid
            ? (API_BASE + "/api/printify/product/" + printifyProductId
               + "/cart_url?variant_id=" + encodeURIComponent(_vid))
            : (API_BASE + "/api/printify/product/" + printifyProductId + "/shopify-url");
          if (_vid) _cartEndpoint += _cartAttributionQuery();
          fetchWithTimeout(
            _cartEndpoint,
            { method: "GET" },
            15000
          )
          .then(function(r) { return r.json(); })
          .then(function(data) {
            // cart_url endpoint returns { status, cart_url, source }
            // shopify-url endpoint returns { status, shopify_url }
            var url = data.cart_url || data.shopify_url;
            if (data.status === "ready" && url) {
              // Carry `source` so the caller can tell the truth about whether
              // the buyer's variant is actually pre-selected. Only the
              // storefront-api cart-permalink pre-selects; the product-page
              // fallback lands them on the shop default.
              resolve({ url: url, source: data.source || null });
            } else {
              var step4 = document.getElementById("ckStep4");
              if (step4) {
                var span = step4.querySelector("span");
                // After the first ~30s, drop the attempt counter for a calmer,
                // honest message — Shopify sync legitimately takes minutes.
                if (span) span.textContent = attempt <= 10
                  ? "Waiting for Shopify to finish publishing…"
                  : "Shopify is still finalizing your product — this can take a few minutes, hang tight…";
              }
              // Past ~45s, give them a way out (see #ckEscape above). The
              // poll keeps running underneath, so waiting still wins if
              // they choose to.
              if (attempt > 12) {
                var esc = document.getElementById("ckEscape");
                if (esc) esc.classList.remove("hidden");
              }
              setTimeout(tick, attempt <= 10 ? 3000 : 7000);
            }
          })
          .catch(function() {
            setTimeout(tick, attempt <= 10 ? 3000 : 7000);
          });
        }
        tick();
      });
    }

    // (Shopify Store / Printify Dashboard buttons removed)

    // Product tiles are NOT pre-rendered on load.
    // renderProducts() is called by _installPreviewImage() once a date is selected and the
    // solar preview loads, ensuring cards only populate after the user picks a date.

    // ── Pre-editor variant picker + confirmation modal ────────────
    // Colour chooser for a merged product (e.g. the mug, whose White/Black
    // colours are separate Printify blueprints). Shows one tile per colour
    // with a live mockup of that colour; picking one resolves to the real
    // child product and runs the normal commit→editor flow. Built
    // dynamically so it doesn't touch the markup. Gated to open only when
    // an image is loaded (so the mockups render).
    function showColorChooser(product) {
      var opts = (product.colorOptions || []).filter(function(o) {
        return o && o.productId && PRODUCTS.some(function(p) { return p.id === o.productId; });
      });
      if (opts.length < 2) {
        showConfirmSelectModal(product, function() { commitProductSelection(product); });
        return;
      }
      var prevFocus = document.activeElement;
      var overlay = document.createElement("div");
      overlay.className = "color-chooser-modal";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Choose a color for " + product.name);

      var backdrop = document.createElement("div");
      backdrop.className = "color-chooser-backdrop";
      overlay.appendChild(backdrop);

      var panel = document.createElement("div");
      panel.className = "color-chooser-panel";
      panel.innerHTML =
        '<button class="color-chooser-close" type="button" aria-label="Close">&#x2715;</button>' +
        '<h2 class="color-chooser-title">' + escapeHtmlSimple(product.name) + '</h2>' +
        '<p class="color-chooser-sub">Choose a color — or pick one later in the editor.</p>' +
        '<div class="color-chooser-grid"></div>' +
        '<button class="color-chooser-skip" type="button" ' +
        'style="margin-top:14px;display:block;width:100%;padding:10px 14px;border:1px solid rgba(255,255,255,0.10);background:transparent;color:var(--text-secondary,#9898b8);border-radius:10px;cursor:pointer;font:inherit;font-size:0.86rem;">' +
        'Skip — pick color later</button>';
      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      // "Skip — pick later" defaults to the first listed colour so the
      // user can keep moving; the swatch row inside the editor (and
      // the variant picker) lets them change it at any point.
      var skipBtn = panel.querySelector(".color-chooser-skip");
      if (skipBtn) {
        skipBtn.addEventListener("click", function () {
          var firstOpt = opts[0];
          var firstChild = firstOpt && PRODUCTS.find(function (p) { return p.id === firstOpt.productId; });
          if (firstChild) {
            if (state.selectedVariantByProduct[firstChild.id] == null && firstChild.variantId != null) {
              state.selectedVariantByProduct[firstChild.id] = firstChild.variantId;
            }
            close();
            commitProductSelection(firstChild);
          } else {
            close();
          }
        });
      }

      var grid = panel.querySelector(".color-chooser-grid");
      opts.forEach(function(opt) {
        var child = PRODUCTS.find(function(p) { return p.id === opt.productId; });
        if (!child) return;
        var tile = document.createElement("button");
        tile.type = "button";
        tile.className = "color-chooser-tile";
        tile.setAttribute("aria-label", opt.label + " " + product.name);
        // Live mockup of this colour.
        var prev = document.createElement("div");
        prev.className = "color-chooser-preview";
        try {
          if (state.originalImage && typeof drawProductMockup === "function" && solarCanvas && solarCanvas.width > 0) {
            var cv = document.createElement("canvas");
            cv.width = 240; cv.height = 240;
            var mctx = cv.getContext("2d"); mctx.scale(2, 2);
            var variant = (typeof getSelectedVariantForProduct === "function") ? getSelectedVariantForProduct(child.id) : null;
            drawProductMockup(mctx, child.id, solarCanvas.width, solarCanvas.height, variant);
            prev.appendChild(cv);
          }
        } catch (_e) {}
        var sw = document.createElement("span");
        sw.className = "color-chooser-swatch";
        sw.style.background = opt.hex || "#888";
        var lbl = document.createElement("span");
        lbl.className = "color-chooser-label";
        lbl.appendChild(sw);
        lbl.appendChild(document.createTextNode(" " + opt.label));
        tile.appendChild(prev);
        tile.appendChild(lbl);
        tile.addEventListener("click", function() {
          // Flash a "you picked this" check + ring before closing, so the
          // user sees feedback before the modal vanishes (friction audit
          // found this felt like the click silently teleported them).
          tile.classList.add("is-picking");
          setTimeout(function () {
            close();
            // Resolve to the real child product and run the standard flow.
            if (state.selectedVariantByProduct[child.id] == null && child.variantId != null) {
              state.selectedVariantByProduct[child.id] = child.variantId;
            }
            commitProductSelection(child);
          }, 220);
        });
        grid.appendChild(tile);
      });

      // Lock page scroll while the chooser is open. Reviewer M1
      // flagged trackpad-flick scrolling products under the modal.
      var _ccPrevOverflow;
      try {
        _ccPrevOverflow = document.documentElement.style.overflow || "";
        document.documentElement.style.overflow = "hidden";
        document.body.classList.add("modal-open");
      } catch (_e) {}
      function close() {
        document.removeEventListener("keydown", onKey);
        if (release) { release(); release = null; }
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        try {
          document.documentElement.style.overflow = _ccPrevOverflow || "";
          var stillOpen = document.querySelector(".modal-overlay") ||
                          document.querySelector(".color-chooser-modal") ||
                          document.querySelector(".confirm-modal:not(.hidden)");
          if (!stillOpen) document.body.classList.remove("modal-open");
        } catch (_e) {}
        try { window.removeEventListener("popstate", close); } catch (_e) {}
        try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (_e) {}
      }
      function onKey(e) { if (e.key === "Escape") { e.preventDefault(); close(); } }
      backdrop.addEventListener("click", close);
      panel.querySelector(".color-chooser-close").addEventListener("click", close);
      document.addEventListener("keydown", onKey);
      // Browser-back closes the chooser cleanly (mirrors M5 fix for
      // the variant modal).
      window.addEventListener("popstate", close);
      var release = (typeof installModalFocusTrap === "function")
        ? installModalFocusTrap(overlay, { onEscape: close }) : null;
    }

    // Single-step variant selection: clicking "Pick a variant" on a product
    // card opens this modal with a scrollable list of variants, a live mockup
    // preview, and a Continue button. Tapping a variant updates the mockup
    // and the summary line; Continue commits the highlighted variant and
    // opens the editor. Replaces the previous two-step flow (inline collapse
    // → per-row Select → confirm dialog) that beta testers found cluttered.

    // Lazy-loaded default RHEF image used as the variant picker's
    // mockup-canvas source BEFORE the user has picked a vibe. URL
    // points at the same AR 2192 HQ RHEF render that bakes into the
    // photoreal Printify default mockups, so the picker preview
    // matches what the photoreal default would have shown — reshaped
    // per-variant.
    var _defaultRhefImage = null;
    var _defaultRhefLoadKicked = false;
    function _ensureDefaultRhefImage() {
      // Already loaded? Return the Image so drawProductMockup uses it.
      if (_defaultRhefImage && _defaultRhefImage.complete && _defaultRhefImage.naturalWidth) {
        return _defaultRhefImage;
      }
      if (!_defaultRhefLoadKicked) {
        _defaultRhefLoadKicked = true;
        var img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = function () {
          _defaultRhefImage = img;
          // Re-render the modal mockup canvas if the variant modal is
          // currently open — the first paint fired before the Image
          // resolved and would have shown the silhouette without a Sun.
          try {
            var modalEl = document.getElementById("confirmSelectModal");
            if (modalEl && !modalEl.classList.contains("hidden")) {
              if (typeof window.SolarArchive._rerenderConfirmMockup === "function") {
                window.SolarArchive._rerenderConfirmMockup();
              }
            }
          } catch (_e) {}
        };
        img.onerror = function () { _defaultRhefLoadKicked = false; };
        // ar2192 = the DEFAULT_LANDING_DATE vibe slug. The full RHEF
        // is 13 MB and would still be downloading when the modal
        // closes — the 256² rhef_thumb is 108 KB (loads in <100 ms)
        // and the picker canvas is only 240² anyway, so the visible
        // resolution is identical. Hard-coded path rather than reading
        // from _vibeManifest because the manifest may not have resolved
        // by the time the variant modal first opens.
        img.src = "/asset/default/vibe/ar2192/rhef_thumb.png";
      }
      // Image still loading or load failed — return null so
      // drawProductMockup falls through to its silhouette path.
      return _defaultRhefImage;
    }
    // Warm the default preview Sun BEFORE the user can open a variant picker.
    // It used to load lazily on first modal open, so the first picker of the
    // session showed a bare silhouette until the image arrived (and on a slow
    // link, long enough to read as broken). The thumb is a ~69 KB edge-static
    // asset, so this is cheap — but it's deferred past load + idle so it can't
    // compete with the landing thumbnails.
    // NOTE: must stay AFTER the `var _defaultRhefImage/_defaultRhefLoadKicked`
    // declarations above — calling it earlier in the IIFE body would be undone
    // when those `var` initializers run and reset both to null/false.
    (function _armDefaultSunPreload() {
      var kick = function () {
        (window.requestIdleCallback || function (cb) { setTimeout(cb, 600); })(
          function () { try { _ensureDefaultRhefImage(); } catch (_e) {} },
          { timeout: 4000 }
        );
      };
      if (document.readyState === "complete") kick();
      else window.addEventListener("load", kick, { once: true });
    })();

    // ── Real Printify mockups inside the size picker ──────────────
    // The picker's canvas composite shows the right SHAPE but not the real
    // product. Once a variant is chosen we ask Printify for an actual
    // rendered photo of that exact variant with the user's Sun on it, so the
    // add-to-cart / open-the-editor decision is made against the real thing.
    //
    // Cost discipline, because every one of these creates a throwaway
    // [MOCKUP] draft on Printify (swept later by _sweep_stale_mockup_drafts):
    //   - ONE camera angle per variant, never the full set
    //   - cached per (product, variant, tier) so re-tapping is free
    //   - debounced, so tapping through four sizes fires once, not four times
    //   - one request in flight at a time; stale replies are dropped
    //   - skipped entirely until the science image is good enough to be worth
    //     a draft (matches the editor button's long-standing rule)
    var _variantMockupCache = {};      // key -> {url} once resolved
    var _variantMockupToken = 0;       // supersedes stale in-flight replies
    var _variantMockupTimer = null;    // debounce handle
    var _VARIANT_MOCKUP_DEBOUNCE_MS = 700;

    function _variantMockupTier() {
      return (state.editorFilter === "rhef" || state.editorFilter === "hq_rhef")
        ? "filtered" : "raw";
    }
    function _variantMockupKey(productId, variantId) {
      return productId + ":" + variantId;
    }
    // Pick ONE image out of Printify's camera set. Prefer the flagged
    // default, then a front view, else whatever came first.
    function _pickOneMockupImage(images) {
      if (!images || !images.length) return null;
      var hit = images.find(function (im) { return im && im.is_default; })
             || images.find(function (im) { return im && im.position === "front"; })
             || images[0];
      return (hit && hit.src) || null;
    }
    // Resolve a Printify upload id for the picker's preview.
    //
    // Deliberately does NOT touch state.uploadedPrintifyIdRaw/Filtered, the
    // cache the editor's mockup button and the checkout upload share. The
    // picker runs before the science FITS has landed, so its source is often
    // the low-res JPG preview; writing that into the shared cache would let a
    // JPG-grade upload be reused for the editor mockup and, worse, the print
    // file. One upload per product+tier per session is plenty for a 240px
    // preview. Keyed by product too (not just tier): the picker opens for a
    // CANDIDATE product before state.selectedProduct is committed to it, so
    // two different products (different aspect ratios) opened in the same
    // session must not share an upload — that was silently reusing the
    // first product's framing on every product opened after it.
    var _pickerUploadIds = {};
    function _ensurePrintifyUploadId(product, tier) {
      var key = product.id + ":" + tier;
      if (_pickerUploadIds[key]) return Promise.resolve(_pickerUploadIds[key]);
      var fname = "preview_" + ((dateInput && dateInput.value) || "image") + "_" +
                  state.wavelength + "_" + product.id + "_" + tier + ".png";
      var canvas, b64;
      try {
        canvas = buildVariantUploadCanvas(product);
        b64 = canvas && canvas.toDataURL("image/png").split(",")[1];
      } catch (_e) { return Promise.reject(new Error("canvas unavailable")); }
      if (!b64) return Promise.reject(new Error("canvas empty"));
      return fetchWithTimeout(API_BASE + "/api/printify/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_name: fname, contents: b64 })
      }, 90000)
        .then(function (r) { return r.ok ? r.json() : r.text().then(function (t) { throw new Error(t); }); })
        .then(function (data) {
          if (!data || !data.id) throw new Error("no image id");
          _pickerUploadIds[key] = data.id;
          return data.id;
        });
    }
    // One variant, one camera. Resolves to an image URL or null.
    function _fetchVariantMockup(product, variantId, tier) {
      return _ensurePrintifyUploadId(product, tier).then(function (imageId) {
        var payload = {
          title: "[MOCKUP] Size picker — " + product.name,
          description: "Auto-generated variant preview",
          blueprint_id: product.blueprintId,
          print_provider_id: product.printProviderId,
          variants: [{ id: variantId, price: 100, is_enabled: true }],
          print_areas: [{
            variant_ids: [variantId],
            placeholders: [{
              position: product.position || "front",
              images: [{ id: imageId, x: 0.5, y: 0.5, scale: 1, angle: 0 }]
            }]
          }]
        };
        return fetchWithTimeout(API_BASE + "/api/printify/product", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        }, 90000);
      })
        .then(function (r) { return r.ok ? r.json() : r.text().then(function (t) { throw new Error(t); }); })
        .then(function (data) { return _pickOneMockupImage(data && data.images); });
    }

    function showConfirmSelectModal(product, onContinue) {
      var modal = document.getElementById("confirmSelectModal");
      var listEl = document.getElementById("confirmSelectVariantList");
      var summaryEl = document.getElementById("confirmSelectSummary");
      var swatchesEl = document.getElementById("confirmSelectColorSwatches");
      var colorLabelEl = document.getElementById("confirmSelectColorLabel");
      var sizeChipsEl = document.getElementById("confirmSelectSizeChips");
      var mockupEl = document.getElementById("confirmSelectMockup");
      var titleEl = document.getElementById("confirmSelectTitle");
      var subEl = document.getElementById("confirmSelectSub");
      var continueBtn = document.getElementById("confirmSelectContinue");
      // Adapt the Continue label to the entry context (persona-sweep
      // finding): "Continue to image" is right on first product pick,
      // but reads as a step-back when the user re-opens the picker
      // from the editor to swap a variant.
      // This modal is the one place the user sees THEIR Sun on the product
      // they picked (the grid behind it is stock photography). So when there
      // is a Sun to print, offer to buy it straight from here and make the
      // editor optional. Hidden in beta, where "buy" is a local zip download
      // rather than a cart — offering "Add to cart" there would be a lie.
      var addBtn = document.getElementById("confirmSelectAddToCart");
      var _step = (state && state.currentStep) || "";
      var _canBuyNow = !!state.originalImage && !BETA_MODE && _step !== "editor";
      if (addBtn) {
        addBtn.classList.toggle("hidden", !_canBuyNow);
        addBtn.textContent = "Add to cart";
      }
      // MH-18: "See it on your wall": the film at the room, this Sun, this product.
      var wallBtn = document.getElementById("confirmSelectWall");
      if (wallBtn) {
        var _wl = state.wavelength, _d = (dateInput && dateInput.value) || "";
        var _canWall = !!(_wl && /^\d{4}-\d{2}-\d{2}$/.test(_d) && product && product.id);
        wallBtn.classList.toggle("hidden", !_canWall);
        if (_canWall) {
          var _wq = new URLSearchParams({ d: _d, t: _solarTimeValue() || "12:00", wl: String(_wl),
                                          space: "room", p: product.id });
          if (state.editorFilter === "rhef" || state.editorFilter === "hq_rhef") _wq.set("look", "rhef");
          wallBtn.setAttribute("href", "/?" + _wq.toString());
        }
      }
      if (continueBtn) {
        if (_step === "editor") continueBtn.textContent = "Apply variant";
        // Image-first funnel (2026-08-09 reorder): the Sun is usually
        // already picked by the time the size modal opens, so the next
        // stop is the editor, not the image step.
        else if (state.originalImage) continueBtn.textContent = "Open the editor";
        else continueBtn.textContent = "Continue to image";
        // The editor keeps full button styling beside "Add to cart": half of
        // the store's tools live there, and as a ghost button it read as
        // disabled (Gilly, 2026-11-27).
        continueBtn.classList.add("confirm-modal-btn-primary");
        continueBtn.classList.remove("confirm-modal-btn-secondary");
      }
      // The "what happens next" note below the button must agree with it.
      var nextNoteEl = document.getElementById("confirmSelectNextNote");
      if (nextNoteEl) {
        nextNoteEl.textContent = _canBuyNow
          ? "Happy with it? Add to cart. Or open the editor to crop, recolor, and add a caption first."
          : (state.originalImage
              ? "Fine-tune your Sun in the editor next."
              : "Pick your Sun image next, then fine-tune in the editor.");
      }
      var closeBtn = document.getElementById("confirmSelectClose");
      var backdrop = document.getElementById("confirmSelectBackdrop");

      if (!modal || !listEl || !continueBtn) {
        if (onContinue) onContinue();
        return;
      }

      var cacheKey = product.blueprintId + "_" + product.printProviderId;
      // Single-variant short-circuit. If the catalog only exposes one
      // variant for this product (e.g. a fixed-size mousepad, a sticker,
      // or an art print with no size/colour permutations), opening the
      // picker just to show one tile is friction. Auto-select the lone
      // variant and run the continue handler immediately — no modal.
      // Cached-variants-only check: if the variant list hasn't been
      // fetched yet we fall through to the modal so the loading
      // skeleton can render. (Gilly: "If there is only one variant,
      // the variant selector doesn't need to be opened.")
      try {
        var _cachedList = variantCache[cacheKey];
        if (Array.isArray(_cachedList)) {
          var _filtered = filterVariantsForProduct(product, _cachedList);
          if (_filtered && _filtered.length === 1) {
            var _v = _filtered[0];
            if (_v && _v.id != null) {
              state.selectedVariantByProduct[product.id] = _v.id;
              state.pendingVariantByProduct[product.id] = undefined;
              if (_v.aspectRatio) {
                state.variantAspectRatioByProduct[product.id] = _v.aspectRatio;
              }
            }
            if (onContinue) onContinue();
            return;
          }
        }
      } catch (_e) { /* fall through to normal modal path */ }
      // Snapshot original state so a Cancel/Esc/backdrop click restores it —
      // the modal mutates state.selectedVariantByProduct + variantAspectRatio
      // + cropZoom live so the mockup re-renders correctly on each tile tap.
      var originalVariantId = state.selectedVariantByProduct[product.id];
      var originalAR = state.variantAspectRatioByProduct[product.id];
      var originalCropZoom = state.cropZoom;

      var pendingVariantId = (originalVariantId != null) ? originalVariantId : product.variantId;
      // Layout mode (set by _renderSelectors): true when the product has
      // BOTH a colour axis and a size axis (clothing-style). Drives which
      // selectors render so we never show two controls for the same choice.
      var _twoAxis = false;

      if (titleEl) titleEl.textContent = product.name;
      if (subEl) {
        subEl.textContent = product._isUserRequested
          ? "Your request (pending review). Choose a variant, then continue."
          : (state.originalImage
              ? "Choose a variant for your Sun."
              : "Choose a variant, then pick your image.");
      }

      function _variantsList() {
        return sortVariantsByPrice(product, filterVariantsForProduct(product, variantCache[cacheKey] || []));
      }
      function _pricingMap() {
        return variantPricingCache[cacheKey] || {};
      }
      // Gilly (2026-07-15): "I never want to see a grid of variants that
      // all have the same price, not even for an instant." Before
      // loadVariantPricing(product) resolves, variantPricingCache[cacheKey]
      // is undefined and priceForVariantDisplay falls through to the flat
      // product.price for every single variant — identical numbers across
      // a size grid that obviously isn't flat-priced. loadVariantPricing
      // always writes SOMETHING to variantPricingCache[cacheKey] once it
      // settles (real data on success, {} on failure — see its catch
      // block), so "key absent" is an unambiguous "still in flight" signal
      // distinct from "resolved, no per-variant data available".
      function _variantPricingLoading() {
        return !variantPricingCache[cacheKey];
      }
      function _priceSpinnerHtml() {
        return '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i><span class="sr-only"> Fetching price…</span>';
      }
      function _priceForVariant(v) {
        // Delegates to the shared retail formula (cost + markup anchored to
        // product.checkoutPrice) so the inline read-only panel and this
        // modal can't drift apart.
        return priceForVariantDisplay(product, v) || product.price || "";
      }
      function _renderSummary(variant) {
        if (!summaryEl) return;
        var ar = getEffectiveAspectRatio(product);
        var simplified = ar ? simplifyAspectRatio(ar.w, ar.h) : null;
        var arText = simplified ? (simplified.w + ":" + simplified.h) : "flexible";
        var priceSegment = "";
        if (_variantPricingLoading()) {
          priceSegment = ' <span class="confirm-summary-dot">·</span> <span class="confirm-summary-price">' + _priceSpinnerHtml() + '</span>';
        } else {
          var price = _priceForVariant(variant);
          if (price) {
            priceSegment = ' <span class="confirm-summary-dot">·</span> <span class="confirm-summary-price">' + escapeHtmlSimple(price) + '</span>';
          }
        }
        summaryEl.innerHTML =
          '<span class="confirm-summary-aspect">Aspect ratio <strong>' + escapeHtmlSimple(arText) + '</strong></span>' +
          priceSegment;
      }
      function _renderMockup(variant) {
        if (!mockupEl) return;
        mockupEl.innerHTML = "";
        mockupEl.classList.remove("empty");
        // Canvas mockup via drawProductMockup is the picker render
        // — the photoreal Printify default exists for at most one
        // variant per product (the default tuple) so it's useless
        // for picking between sizes. drawProductMockup composites
        // the editor source onto the product silhouette, so the user
        // sees their image (or a clean product silhouette if no
        // image is loaded yet) at the SHAPE of the selected variant.
        //
        // Canvas dimensions follow getEffectiveAspectRatio(product),
        // which reads state.variantAspectRatioByProduct[product.id]
        // — _selectInModal updates that on every variant tap, so
        // the canvas reshapes live as the user clicks through sizes.
        var ar = null;
        try {
          ar = (typeof getEffectiveAspectRatio === "function")
            ? getEffectiveAspectRatio(product) : null;
        } catch (_e) {}
        // drawProductMockup renders into a FIXED 160×160 logical space — its
        // per-product silhouette geometry is tuned to it, and every other
        // caller (gallery cards etc.) feeds it a matching 160 canvas. Use the
        // same 160 logical size here. The prior code built a 240-logical
        // canvas, so drawProductMockup painted only the top-left 160 and the
        // product landed in the corner. (ar is no longer used for sizing —
        // drawProductMockup already draws each variant at its correct shape.)
        var canvasW = 160, canvasH = 160;
        // Container reshapes with the canvas — clear the aspect-ratio
        // inline style from the prior (default-mockup) path and let
        // the canvas dictate the box dimensions instead.
        mockupEl.style.aspectRatio = "";
        mockupEl.style.width = "auto";
        mockupEl.style.height = "auto";
        // Promote the editor filter to the highest available tier
        // (HQ RHEF > RHEF/Raw > JPG) before snapshotting, so the
        // picker uses the best version of the source image when one
        // exists. No-op when state.editorFilter is already at the
        // best tier or when no image has been loaded yet.
        if (typeof _promoteFilterToBest === "function") {
          try { _promoteFilterToBest(); } catch (_e) {}
        }
        try {
          var c = document.createElement("canvas");
          // 2x backing store for crisp rendering on retina displays
          c.width = canvasW * 2;
          c.height = canvasH * 2;
          c.className = "confirm-mockup-canvas";
          // Backing is 160-logical @2×; display it larger so the preview fills
          // the modal box. A canvas upscales cleanly via CSS.
          c.style.width = "240px";
          c.style.height = "240px";
          c.style.display = "block";
          c.style.margin = "0 auto";
          var mctx = c.getContext("2d");
          mctx.scale(2, 2);
          // Source dimensions for drawProductMockup. solarCanvas is
          // the editor DOM canvas; when an image is loaded its
          // width/height reflect the current source. If empty
          // (product-first cold load before image pick) fall back to
          // the canvas dimensions so drawProductMockup at least
          // renders the product silhouette with the background fill.
          // Only bind the (possibly empty) editor canvas when the user has
          // actually loaded their OWN image. In the product-first flow the
          // editor is empty pre-pick, and forcing it (useSelectedSource) left
          // the mockup sourceless — a bare silhouette with no Sun. Otherwise
          // let drawProductMockup use the SAME shared-source path the gallery
          // tiles use (which shows the default Sun), with the AR 2192 RHEF
          // thumb as a fallback so a real Sun renders on every variant even
          // before an image is picked. _ensureDefaultRhefImage() lazily loads
          // that thumb and re-renders the modal canvas on load.
          // If an image is installed it IS the user's Sun, whether or not it
          // is still the landing default. Dropping the isDefaultActive term
          // matters now that the grid behind this modal is stock photography:
          // this canvas is where they confirm their own Sun on the product.
          var hasUserImg = !!(state && state.originalImage)
                           && solarCanvas && solarCanvas.width > 0;
          var srcW = hasUserImg ? solarCanvas.width : canvasW;
          var srcH = hasUserImg ? solarCanvas.height : canvasH;
          var _mkOpts = hasUserImg
            ? { useSelectedSource: true }
            : { fallbackSrc: _ensureDefaultRhefImage() };
          drawProductMockup(mctx, product.id, srcW, srcH, variant, _mkOpts);
          mockupEl.appendChild(c);
          _lookNotice(mockupEl.parentElement, "example-confirm",
            hasUserImg ? null : "Example Sun from 24 Oct 2014. Pick a date to see yours.", true);
        } catch (e) {
          mockupEl.classList.add("empty");
        }
        // The canvas above is the instant answer. Ask Printify for a real
        // photo of this exact variant in the background and swap it in.
        _scheduleVariantMockup(variant);
      }

      // Paint a resolved Printify photo over the canvas composite. Kept
      // visually identical in size so the swap doesn't jump the layout.
      function _paintVariantMockup(url) {
        if (!mockupEl || !url) return;
        var img = new Image();
        img.alt = product.name + " preview";
        img.className = "confirm-mockup-canvas";
        img.style.width = "240px";
        img.style.height = "auto";
        img.style.borderRadius = "10px";
        img.onload = function () {
          // Only paint if this is still the variant on screen.
          if (!mockupEl.isConnected) return;
          mockupEl.innerHTML = "";
          mockupEl.classList.remove("empty");
          mockupEl.appendChild(img);
          _setVariantMockupNote("");
        };
        img.src = url;
      }
      // Progress line under the picker's preview. `busy` adds the Font
      // Awesome spinner already used elsewhere in the app (the bare
      // .spinner class has no standalone rule — only .status-msg .spinner
      // — so fa-spin is the one that actually animates here).
      function _setVariantMockupNote(text, busy) {
        if (!mockupEl) return;
        var note = mockupEl.parentNode && mockupEl.parentNode.querySelector(".confirm-mockup-note");
        if (!text) { if (note) note.remove(); return; }
        if (!note) {
          note = document.createElement("div");
          note.className = "confirm-mockup-note";
          note.style.cssText = "font-size:0.75rem;opacity:0.72;margin-top:8px;text-align:center;" +
                               "display:flex;align-items:center;justify-content:center;gap:7px;";
          note.setAttribute("role", "status");
          note.setAttribute("aria-live", "polite");
          if (mockupEl.parentNode) mockupEl.parentNode.insertBefore(note, mockupEl.nextSibling);
        }
        note.innerHTML = (busy ? '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ' : "") +
                         escapeHtmlSimple(text);
      }
      // Debounced, cached, one-in-flight request for the real photo.
      function _scheduleVariantMockup(variant) {
        var vid = (variant && variant.id) || pendingVariantId;
        if (!vid || !product.blueprintId || !product.printProviderId) return;
        // Only requirement is that there IS an image. Deliberately looser
        // than the editor's mockup button, which refuses below MQ: that rule
        // protects print quality, and this is a preview of SHAPE and finish.
        // The picker runs before the science FITS lands, so demanding MQ here
        // would mean the real photo essentially never appeared. The print
        // file is composed separately at checkout and keeps its own gate.
        var q = (typeof _printQualityState === "function") ? _printQualityState() : "hq_ready";
        if (!state.originalImage || q === "no_image") {
          _setVariantMockupNote("");
          return;
        }
        // ONE mockup per variant per session, full stop. Tier and quality are
        // deliberately NOT part of the key: both drift upward while the
        // science image loads (jpg → raw → rhef), and including them meant
        // every tap during that window burned another Printify draft. At the
        // 240px preview size the tiers are near-indistinguishable, so the
        // extra drafts bought nothing.
        var tier = _variantMockupTier();
        var key = _variantMockupKey(product.id, vid);
        var cached = _variantMockupCache[key];
        if (cached && cached.url) { _paintVariantMockup(cached.url); return; }

        if (_variantMockupTimer) clearTimeout(_variantMockupTimer);
        var myToken = ++_variantMockupToken;
        _setVariantMockupNote("Rendering a real product photo…", true);
        _variantMockupTimer = setTimeout(function () {
          if (myToken !== _variantMockupToken) return;   // superseded by a newer tap
          _fetchVariantMockup(product, vid, tier)
            .then(function (url) {
              if (myToken !== _variantMockupToken) return;
              if (!url) { _setVariantMockupNote(""); return; }
              _variantMockupCache[key] = { url: url };
              _paintVariantMockup(url);
            })
            .catch(function () {
              if (myToken !== _variantMockupToken) return;
              // Non-fatal: the canvas composite is still on screen and is a
              // perfectly usable preview. Say nothing rather than alarm.
              _setVariantMockupNote("");
            });
        }, _VARIANT_MOCKUP_DEBOUNCE_MS);
      }
      function _selectInModal(vid) {
        pendingVariantId = vid;
        // Mutate live state so getEffectiveAspectRatio() reflects this choice
        // when re-rendering the mockup, and so the editor opens with the
        // correct frame on Continue. Restored on Cancel.
        state.selectedVariantByProduct[product.id] = vid;
        var variants = _variantsList();
        var v = variants.find(function(x) { return x.id === vid; });
        if (v) {
          var parsedAR = parseVariantAspectRatio(v);
          if (parsedAR) state.variantAspectRatioByProduct[product.id] = parsedAR;
          else delete state.variantAspectRatioByProduct[product.id];
        }
        // Variant-driven aspect ratios should use FILL (cropZoom=100) so the
        // print area is covered edge-to-edge — switching variants while
        // letterboxing is in effect leaves dead bars that don't match the
        // print outcome. Fill is the most faithful preview of "your image
        // covers this surface." Products with an extreme print panel (e.g.
        // crew socks at 1:2.83) override via `initialCropZoom` so the
        // editor opens with the disk-inscribed view instead of a thin
        // vertical band that's mostly outside the disk.
        state.cropZoom = (typeof product.initialCropZoom === "number" && product.initialCropZoom > 0)
          ? product.initialCropZoom
          : 100;
        listEl.querySelectorAll(".confirm-variant-tile").forEach(function(t) {
          var match = parseInt(t.dataset.variantId, 10) === vid;
          t.classList.toggle("active", match);
          t.setAttribute("aria-selected", match ? "true" : "false");
        });
        // Update the swatch row's active highlight too — handles both
        // tile clicks (which need the swatch to follow) and swatch
        // clicks (which already routed through this function).
        if (swatchesEl) {
          var newColor = v && variantColorOption(v);
          var newHex = newColor && newColor.hex;
          swatchesEl.querySelectorAll(".confirm-color-swatch").forEach(function(s) {
            s.classList.toggle("active", s.dataset.hex === newHex);
          });
        }
        // Re-render the size chips so the active size + unavailable
        // shading update when colour changes (a size dimmed under
        // "Red" may light up again under "Black", etc.). Only in
        // 2-axis mode — single-axis layouts hide the chips entirely,
        // and re-rendering would re-show the redundant row.
        if (_twoAxis && typeof _renderSizeChips === "function") _renderSizeChips();
        if (typeof _setColorLabel === "function") _setColorLabel();
        // Refresh any extra colour-axis rows (e.g. wall-clock hands) so
        // the active swatch + the "<Label>: <value>" header update.
        if (product.colorAxes && typeof _renderAllExtraAxes === "function") _renderAllExtraAxes();
        _renderSummary(v);
        _renderMockup(v);
      }
      // Expose a "re-paint with the current pending variant" hook so
      // the lazy default-RHEF image loader can refresh the canvas
      // when its onload fires AFTER the first _renderMockup paint.
      try {
        window.SolarArchive = window.SolarArchive || {};
        window.SolarArchive._rerenderConfirmMockup = function () {
          try {
            var vlist = _variantsList();
            var pv = vlist.find(function (x) { return x.id === pendingVariantId; }) || vlist[0];
            if (pv) _renderMockup(pv);
          } catch (_e) {}
        };
      } catch (_e) {}
      // Human term for what the colour axis actually changes on THIS
      // product, so the swatches aren't unlabelled squares. Frames /
      // garments are the common cases; default to a plain "Color".
      function _colorAxisTerm() {
        var n = ((product && product.name) || "").toLowerCase();
        if (/frame/.test(n)) return "Frame color";
        if (/shirt|tee|hoodie|sweat|tank|crew|garment|apparel/.test(n)) return "Garment color";
        return "Color";
      }
      // Update the swatch-row label to "<term>: <selected colour>" with
      // a help tooltip clarifying it's the physical product, not the
      // solar image. Hidden whenever the swatch row is hidden.
      function _setColorLabel() {
        if (!colorLabelEl) return;
        if (!swatchesEl || swatchesEl.classList.contains("hidden")) {
          colorLabelEl.classList.add("hidden");
          colorLabelEl.textContent = "";
          return;
        }
        var term = _colorAxisTerm();
        var v = _variantsList().find(function(x) { return x.id === pendingVariantId; });
        var c = v && variantColorOption(v);
        colorLabelEl.textContent = term + (c && c.name ? ": " + c.name : "");
        colorLabelEl.title = "Sets the " + term.toLowerCase() +
          " of the printed product — your solar image stays the same.";
        if (swatchesEl) swatchesEl.setAttribute("aria-label", term);
        colorLabelEl.classList.remove("hidden");
      }
      // Build the colour-swatch row: one square per distinct colour
      // across the product's variants. Clicking a swatch jumps to a
      // variant matching that colour, preferring one that shares the
      // currently-active variant's size when possible (so toggling
      // "Black → Red" on a 2XL stays on 2XL).
      function _renderColorSwatches() {
        if (!swatchesEl) return;
        var variants = _variantsList();
        // Map colourHex → { name, sample variants[] } keyed by hex so
        // multiple "Solid Red"-ish names collapse onto a single swatch.
        var bucketsByHex = {};
        var orderedHexes = [];
        variants.forEach(function(v) {
          var c = variantColorOption(v);
          if (!c) return;
          if (!bucketsByHex[c.hex]) {
            bucketsByHex[c.hex] = { name: c.name, variants: [] };
            orderedHexes.push(c.hex);
          }
          bucketsByHex[c.hex].variants.push(v);
        });
        if (orderedHexes.length < 2) {
          // 0 colours → product has no colour option to swatch.
          // 1 colour → swatch row is redundant; the variant list is the picker.
          swatchesEl.classList.add("hidden");
          swatchesEl.innerHTML = "";
          if (typeof _setColorLabel === "function") _setColorLabel();
          return;
        }
        // Resolve the active variant's colour so we can mark a swatch
        // as currently selected.
        var activeVariant = variants.find(function(v) { return v.id === pendingVariantId; });
        var activeColor = activeVariant && variantColorOption(activeVariant);
        var activeHex = activeColor && activeColor.hex;
        // Detect "dark" swatches so the CSS can ring them with a
        // lighter outline that's visible on the modal background.
        function _isDark(hex) {
          var r = parseInt(hex.slice(1, 3), 16);
          var g = parseInt(hex.slice(3, 5), 16);
          var b = parseInt(hex.slice(5, 7), 16);
          // Standard relative luminance, threshold ≈ 28%.
          return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.28;
        }
        var html = "";
        orderedHexes.forEach(function(hex) {
          var bucket = bucketsByHex[hex];
          var isActive = (hex === activeHex) ? " active" : "";
          var tone = _isDark(hex) ? "dark" : "light";
          html += '<button type="button" role="option" class="confirm-color-swatch' + isActive + '"' +
                  ' data-hex="' + hex + '"' +
                  ' data-tone="' + tone + '"' +
                  ' title="' + escapeHtmlSimple(bucket.name) + '"' +
                  ' style="background:' + hex + ';"></button>';
        });
        swatchesEl.innerHTML = html;
        swatchesEl.classList.remove("hidden");
        _setColorLabel();
      }

      function _onSwatchClick(hex) {
        var variants = _variantsList();
        // Try to keep the user on the same size when they switch colours.
        var current = variants.find(function(v) { return v.id === pendingVariantId; });
        var currentSize = _variantSize(current);
        var pool = variants.filter(function(v) {
          var c = variantColorOption(v);
          return c && c.hex === hex;
        });
        if (!pool.length) return;
        var pick = currentSize
          ? pool.find(function(v) { return _variantSize(v) === currentSize; }) || pool[0]
          : pool[0];
        // Also preserve any extra colour axes (e.g. wall-clock hands)
        // when switching the primary colour.
        if (product.colorAxes && product.colorAxes.length) {
          var preserved = pool.filter(function(v) {
            return (product.colorAxes || []).every(function(ax) {
              var cur = _variantAxisValue(current, ax);
              if (cur == null) return true;
              return _variantAxisValue(v, ax) === cur;
            });
          });
          if (preserved.length) pick = preserved[0];
        }
        _selectInModal(pick.id);
      }

      // ── Extra colour axes (e.g. wall-clock hands) ─────────────────
      // Read variant.options[<matching key>] case-insensitively. Each
      // axis declares a string regex (axisDef.keyPattern) to match
      // catalog key variations like "Hands" / "hand".
      function _variantAxisValue(v, axisDef) {
        if (!v || !v.options || !axisDef) return null;
        var re = new RegExp(axisDef.keyPattern || ("^" + axisDef.key + "$"), "i");
        var keys = Object.keys(v.options);
        for (var i = 0; i < keys.length; i++) {
          if (re.test(keys[i])) {
            var val = v.options[keys[i]];
            return (val == null || val === "") ? null : String(val);
          }
        }
        return null;
      }

      // Build a swatch row for an extra colour axis. Returns the
      // container element (a div appended after the primary swatches).
      // Reuses .confirm-color-swatch styling so it matches visually.
      function _ensureExtraAxesEl() {
        var el = document.getElementById("confirmSelectExtraAxes");
        if (!el && swatchesEl && swatchesEl.parentNode) {
          el = document.createElement("div");
          el.id = "confirmSelectExtraAxes";
          el.className = "confirm-extra-axes";
          swatchesEl.parentNode.insertBefore(el, swatchesEl.nextSibling);
        }
        return el;
      }
      function _renderExtraAxisSwatches(axisDef) {
        var container = _ensureExtraAxesEl();
        if (!container) return;
        var variants = _variantsList();
        // Bucket variants by this axis's value.
        var ordered = [];
        var bucketsByVal = {};
        variants.forEach(function(v) {
          var val = _variantAxisValue(v, axisDef);
          if (!val) return;
          if (!bucketsByVal[val]) {
            bucketsByVal[val] = { variants: [], hex: hexForColorName(val) || "#888" };
            ordered.push(val);
          }
          bucketsByVal[val].variants.push(v);
        });
        if (ordered.length < 2) return; // nothing meaningful to pick

        var activeV = variants.find(function(v) { return v.id === pendingVariantId; });
        var activeVal = _variantAxisValue(activeV, axisDef);
        var label = axisDef.label || axisDef.key;

        var html = '<div class="confirm-axis-label" title="' +
          escapeHtmlSimple("Sets the " + label.toLowerCase() + " of the printed product — your solar image stays the same.") +
          '">' + escapeHtmlSimple(label) + (activeVal ? ": " + escapeHtmlSimple(activeVal) : "") + '</div>' +
          '<div class="confirm-color-swatches" role="listbox" aria-label="' + escapeHtmlSimple(label) + '" data-axis-key="' + escapeHtmlSimple(axisDef.key) + '">';
        ordered.forEach(function(val) {
          var hex = bucketsByVal[val].hex;
          var isActive = (val === activeVal) ? " active" : "";
          var tone = (function(h) {
            var r = parseInt(h.slice(1,3),16), g = parseInt(h.slice(3,5),16), b = parseInt(h.slice(5,7),16);
            return ((0.2126*r + 0.7152*g + 0.0722*b)/255 < 0.28) ? "dark" : "light";
          })(hex);
          html += '<button type="button" role="option" class="confirm-color-swatch' + isActive + '"' +
                  ' data-axis-value="' + escapeHtmlSimple(val) + '"' +
                  ' data-tone="' + tone + '"' +
                  ' title="' + escapeHtmlSimple(val) + '"' +
                  ' style="background:' + hex + ';"></button>';
        });
        html += '</div>';
        // Append/replace this axis's block inside the container.
        var blockId = "confirmSelectAxis_" + axisDef.key;
        var existing = document.getElementById(blockId);
        var wrap = document.createElement("div");
        wrap.id = blockId;
        wrap.innerHTML = html;
        if (existing) existing.replaceWith(wrap);
        else container.appendChild(wrap);
      }
      function _renderAllExtraAxes() {
        if (!product.colorAxes || !product.colorAxes.length) {
          var el = document.getElementById("confirmSelectExtraAxes");
          if (el) el.innerHTML = "";
          return;
        }
        var el = _ensureExtraAxesEl();
        if (el) el.innerHTML = ""; // clear stale before re-render
        product.colorAxes.forEach(function(ax) { _renderExtraAxisSwatches(ax); });
      }
      function _onExtraAxisClick(axisKey, value) {
        var axisDef = (product.colorAxes || []).find(function(a) { return a.key === axisKey; });
        if (!axisDef) return;
        var variants = _variantsList();
        var current = variants.find(function(v) { return v.id === pendingVariantId; });
        // Preserve the primary (base) colour + any OTHER extra axes;
        // only the clicked axis flips to `value`.
        var primary = variantColorOption(current);
        var primaryHex = primary && primary.hex;
        var otherAxisVals = (product.colorAxes || [])
          .filter(function(a) { return a.key !== axisKey; })
          .map(function(a) { return { ax: a, want: _variantAxisValue(current, a) }; });
        var pool = variants.filter(function(v) {
          if (_variantAxisValue(v, axisDef) !== value) return false;
          if (primaryHex) {
            var c = variantColorOption(v);
            if (c && c.hex !== primaryHex) return false;
          }
          for (var i = 0; i < otherAxisVals.length; i++) {
            var oth = otherAxisVals[i];
            if (oth.want != null && _variantAxisValue(v, oth.ax) !== oth.want) return false;
          }
          return true;
        });
        if (!pool.length) {
          // Loosen: same axis value only.
          pool = variants.filter(function(v) { return _variantAxisValue(v, axisDef) === value; });
        }
        if (pool.length) _selectInModal(pool[0].id);
      }

      // Read whichever option key carries a size value. Most providers
      // use lower-case "size"; a handful use "Size" or other casings,
      // and a few products (mug 15oz) only have a single variant with
      // no size key at all — _variantSize returns null in that case.
      function _variantSize(v) {
        if (!v || !v.options) return null;
        var keys = Object.keys(v.options);
        for (var i = 0; i < keys.length; i++) {
          if (/^size$/i.test(keys[i])) {
            var val = v.options[keys[i]];
            if (val != null && val !== "") return String(val);
          }
        }
        return null;
      }

      // Build the size-chip row. Ordered S → M → L → XL → 2XL → 3XL …
      // by parsing common size tokens; anything that doesn't match
      // falls back to original catalog order.
      var _SIZE_ORDER_HINT = {
        "xxs": 0, "xs": 1, "s": 2, "small": 2, "m": 3, "medium": 3,
        "l": 4, "large": 4, "xl": 5, "2xl": 6, "xxl": 6, "3xl": 7, "xxxl": 7,
        "4xl": 8, "5xl": 9, "6xl": 10,
      };
      function _sizeSortKey(label, fallbackIdx) {
        var s = String(label || "").toLowerCase().trim();
        if (_SIZE_ORDER_HINT[s] != null) return _SIZE_ORDER_HINT[s];
        // "Size 10" / "10 oz" / "8 x 10" → try to peel off a leading number.
        var m = /^(\d+)/.exec(s);
        if (m) return 100 + parseInt(m[1], 10);
        return 1000 + fallbackIdx;
      }

      function _renderSizeChips() {
        if (!sizeChipsEl) return;
        var variants = _variantsList();
        // Bucket variants by size string; preserve first-seen order so
        // unknown labels keep their original catalog ordering.
        var bucketsBySize = {};
        var orderedSizes = [];
        variants.forEach(function(v) {
          var sz = _variantSize(v);
          if (!sz) return;
          if (!bucketsBySize[sz]) {
            bucketsBySize[sz] = { variants: [], firstIdx: orderedSizes.length };
            orderedSizes.push(sz);
          }
          bucketsBySize[sz].variants.push(v);
        });
        if (orderedSizes.length < 2) {
          // Hide the row when only 0 or 1 sizes exist — nothing to pick.
          sizeChipsEl.classList.add("hidden");
          sizeChipsEl.innerHTML = "";
          return;
        }
        // Stable-sort with the hint table.
        orderedSizes.sort(function(a, b) {
          return _sizeSortKey(a, bucketsBySize[a].firstIdx) - _sizeSortKey(b, bucketsBySize[b].firstIdx);
        });

        var activeVariant = variants.find(function(v) { return v.id === pendingVariantId; });
        var activeSize = _variantSize(activeVariant);
        var activeColor = activeVariant && variantColorOption(activeVariant);
        var activeHex = activeColor && activeColor.hex;
        var pricingLoading = _variantPricingLoading();

        var html = "";
        orderedSizes.forEach(function(sz) {
          var bucket = bucketsBySize[sz];
          var isActive = (sz === activeSize) ? " active" : "";
          // Mark unavailable if the active colour doesn't ship in this size.
          var unavailable = false;
          if (activeHex) {
            unavailable = !bucket.variants.some(function(v) {
              var c = variantColorOption(v);
              return c && c.hex === activeHex;
            });
          }
          // STRESS-016: show the price for this size next to the chip
          // label so users can compare across sizes without clicking
          // each chip. Prefer the variant matching the active colour;
          // fall back to the first variant in the bucket.
          var priceVariant = activeHex && bucket.variants.find(function(v) {
            var c = variantColorOption(v); return c && c.hex === activeHex;
          });
          if (!priceVariant) priceVariant = bucket.variants[0];
          var priceStr = (!pricingLoading && priceVariant) ? priceForVariantDisplay(product, priceVariant) : "";
          var priceMarkup = pricingLoading
            ? '<span class="confirm-size-chip-price">' + _priceSpinnerHtml() + '</span>'
            : (priceStr ? '<span class="confirm-size-chip-price">' + escapeHtmlSimple(priceStr) + '</span>' : '');
          html += '<button type="button" role="option" class="confirm-size-chip' + isActive + '"' +
                  ' data-size="' + escapeHtmlSimple(sz) + '"' +
                  (unavailable ? ' data-unavailable="true"' : '') +
                  ' title="' + escapeHtmlSimple(sz) + (pricingLoading ? " — fetching price" : (priceStr ? " — " + priceStr : "")) + (unavailable ? " (not in this colour)" : "") + '">' +
                  '<span class="confirm-size-chip-label">' + escapeHtmlSimple(sz) + '</span>' +
                  priceMarkup +
                  '</button>';
        });
        sizeChipsEl.innerHTML = html;
        sizeChipsEl.classList.remove("hidden");
      }

      function _onSizeChipClick(size) {
        var variants = _variantsList();
        // Match the active colour where possible; otherwise pick any
        // variant with the chosen size.
        var current = variants.find(function(v) { return v.id === pendingVariantId; });
        var currentColor = current && variantColorOption(current);
        var currentHex = currentColor && currentColor.hex;
        var pool = variants.filter(function(v) { return _variantSize(v) === size; });
        if (!pool.length) return;
        var pick = currentHex
          ? pool.find(function(v) {
              var c = variantColorOption(v);
              return c && c.hex === currentHex;
            }) || pool[0]
          : pool[0];
        _selectInModal(pick.id);
      }

      function _renderTiles() {
        var variants = _variantsList();
        if (!variants.length) {
          listEl.innerHTML = '<div class="confirm-variant-empty">No variant info available</div>';
          return;
        }
        if (!variants.find(function(v) { return v.id === pendingVariantId; })) {
          pendingVariantId = variants[0].id;
        }
        var html = "";
        // Round products read as "diameter", everything else reads "tall".
        // Printify's clock variants are square print areas (1:1) so width
        // and height converge — the user-facing word matters, not the math.
        // Honors printShape so user-requested round products get the
        // right label too.
        var isRound = (product.id === "wall_clock") || (product && product.printShape === "circle");
        var pricingLoading = _variantPricingLoading();
        variants.forEach(function(v) {
          var label = variantLabel(v);
          var price = pricingLoading ? "" : _priceForVariant(v);
          var priceMarkup = pricingLoading
            ? '<span class="confirm-variant-tile-price">' + _priceSpinnerHtml() + '</span>'
            : (price ? '<span class="confirm-variant-tile-price">' + escapeHtmlSimple(price) + '</span>' : '');
          var dims = getVariantPrintDims(v);
          var dimSuffix = isRound ? '" diameter' : '" tall';
          var heightText = dims ? dims.heightIn.toFixed(1) + dimSuffix : "";
          var isActive = (v.id === pendingVariantId);
          var tooltip = label + (pricingLoading ? " — fetching price" : (price ? " — " + price : "")) + (dims ? " — " + dims.widthIn.toFixed(1) + '" × ' + dims.heightIn.toFixed(1) + '"' : "");
          html +=
            '<button type="button" role="option"' +
              ' class="confirm-variant-tile' + (isActive ? ' active' : '') + '"' +
              ' aria-selected="' + (isActive ? "true" : "false") + '"' +
              ' data-variant-id="' + v.id + '"' +
              ' title="' + escapeHtmlSimple(tooltip) + '">' +
              '<span class="confirm-variant-tile-label">' + escapeHtmlSimple(label) + '</span>' +
              priceMarkup +
              (heightText ? '<span class="confirm-variant-tile-dims">' + escapeHtmlSimple(heightText) + '</span>' : '') +
            '</button>';
        });
        listEl.innerHTML = html;
        var active = listEl.querySelector(".confirm-variant-tile.active");
        if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
      }
      // Decide how many real variant axes this product has, then render
      // ONLY the selector(s) that fit — never two controls for the same
      // choice (the redundancy beta testers hit on single-axis products
      // like photo tiles, where size-chips duplicated the variant grid).
      //   • 2 axes (colour × size, e.g. shirts): compose via swatches +
      //     size-chips; hide the full variant grid (it'd be a big
      //     colour×size wall that the two selectors already cover).
      //   • ≤1 axis (size-only tiles/prints, colour-only, single variant):
      //     the rich variant tiles ARE the selector; hide chips + swatches.
      function _axisInfo() {
        var variants = _variantsList();
        var colors = {}, sizes = {};
        variants.forEach(function(v) {
          var c = variantColorOption(v);
          if (c && c.hex) colors[c.hex] = 1;
          var s = _variantSize(v);
          if (s) sizes[s] = 1;
        });
        var nColors = Object.keys(colors).length;
        var nSizes = Object.keys(sizes).length;
        return { twoAxis: (nColors > 1 && nSizes > 1) };
      }
      function _renderSelectors() {
        // Multi-colour-axis products (e.g. wall clock: base × hands) get
        // one swatch row per axis, composing the selection. The variant
        // grid is hidden so the modal stays compact.
        if (product.colorAxes && product.colorAxes.length) {
          _twoAxis = true; // suppress the "re-render chips on swatch click" path
          _renderColorSwatches();
          _renderAllExtraAxes();
          if (sizeChipsEl) { sizeChipsEl.innerHTML = ""; sizeChipsEl.classList.add("hidden"); }
          if (listEl) { listEl.innerHTML = ""; listEl.classList.add("hidden"); }
          return;
        }
        _twoAxis = _axisInfo().twoAxis;
        if (_twoAxis) {
          _renderColorSwatches();
          _renderSizeChips();
          // Hide the redundant full variant grid.
          if (listEl) { listEl.innerHTML = ""; listEl.classList.add("hidden"); }
          var _xa = document.getElementById("confirmSelectExtraAxes");
          if (_xa) _xa.innerHTML = "";
        } else {
          if (listEl) listEl.classList.remove("hidden");
          _renderTiles();
          if (swatchesEl) { swatchesEl.innerHTML = ""; swatchesEl.classList.add("hidden"); }
          if (sizeChipsEl) { sizeChipsEl.innerHTML = ""; sizeChipsEl.classList.add("hidden"); }
          if (colorLabelEl) { colorLabelEl.classList.add("hidden"); colorLabelEl.textContent = ""; }
          var _xa2 = document.getElementById("confirmSelectExtraAxes");
          if (_xa2) _xa2.innerHTML = "";
        }
      }
      function _refreshAfterPricing() {
        // Re-render the active selector(s) + summary so the real Printify
        // cost replaces the placeholder "From $X.XX" label.
        _renderSelectors();
        var variants = _variantsList();
        var v = variants.find(function(x) { return x.id === pendingVariantId; });
        _renderSummary(v || null);
      }
      // Expose for the background-freshness path in loadVariantPricing
      // so a cached-render → fresh-fetch delta repaints the live modal.
      try {
        window.SolarArchive = window.SolarArchive || {};
        window.SolarArchive._refreshConfirmPricing = _refreshAfterPricing;
      } catch (_e) {}
      function _bootstrap() {
        // Variants AND per-variant pricing are needed for the full picker.
        // Variants are fast (catalog API), pricing is slower (must scan shop
        // products on cold cache). Show variants as soon as they arrive so
        // the user can interact, then re-render the price labels in place
        // when pricing lands.
        if (variantCache[cacheKey]) {
          _renderSelectors();
          _selectInModal(pendingVariantId);
        } else {
          listEl.innerHTML = '<div class="confirm-variant-loading"><div class="spinner" style="width:16px;height:16px;display:inline-block;vertical-align:-3px;margin-right:6px;"></div> Loading sizes &amp; colors…</div>';
          if (swatchesEl) swatchesEl.classList.add("hidden");
          if (sizeChipsEl) sizeChipsEl.classList.add("hidden");
          _renderSummary(null);
          _renderMockup(null);
          loadVariants(product).then(function() {
            // Single-variant cold-path skip (persona-sweep finding):
            // when the catalog turns out to expose exactly one variant
            // after the fetch resolves, auto-commit and close the
            // modal — the cached-path short-circuit at the top of
            // showConfirmSelectModal handles the warm case; this
            // handles the cold one. Avoids spinning the user up to
            // pick the only option.
            var _filtered = _variantsList();
            if (_filtered && _filtered.length === 1 && typeof onContinue === "function") {
              var _v = _filtered[0];
              if (_v && _v.id != null) {
                state.selectedVariantByProduct[product.id] = _v.id;
                state.pendingVariantByProduct[product.id] = undefined;
                if (_v.aspectRatio) state.variantAspectRatioByProduct[product.id] = _v.aspectRatio;
                pendingVariantId = _v.id;
              }
              _close(false);
              onContinue();
              return;
            }
            _renderSelectors();
            var variants = _variantsList();
            var first = variants.find(function(v) { return v.id === pendingVariantId; }) || variants[0];
            if (first) _selectInModal(first.id);
            else _renderSummary(null);
          }).catch(function() {
            listEl.innerHTML = '<div class="confirm-variant-empty">Could not load variants. Try again in a moment.</div>';
          });
        }
        // Pricing fetch runs in parallel — refresh tiles when it lands.
        loadVariantPricing(product).then(function() {
          if (modal.classList.contains("hidden")) return; // user closed already
          _refreshAfterPricing();
        });
      }

      // Focus trap — installed at modal open below, released here.
      // The released() function restores focus to whatever was
      // focused before the modal opened so the page reads naturally
      // to keyboard / screen-reader users.
      var _releaseFocusTrap = null;
      function _close(restoreState) {
        modal.classList.add("hidden");
        // Release the page-scroll lock acquired when the modal opened.
        try {
          document.documentElement.style.overflow = document.documentElement.dataset._prevOverflow || "";
          delete document.documentElement.dataset._prevOverflow;
          // Only drop modal-open if nothing else is open (a stacked
          // showInfo or color chooser still wants the FAB hidden).
          var stillOpen = document.querySelector(".modal-overlay") ||
                          document.querySelector(".color-chooser-modal");
          if (!stillOpen) document.body.classList.remove("modal-open");
        } catch (_e) {}
        // Release popstate listener wired below (browser-back from an
        // open variant modal should close the modal AND release the
        // scroll lock — reviewer M5).
        try { window.removeEventListener("popstate", onCancel); } catch (_e) {}
        if (restoreState) {
          if (originalVariantId == null) delete state.selectedVariantByProduct[product.id];
          else state.selectedVariantByProduct[product.id] = originalVariantId;
          if (originalAR == null) delete state.variantAspectRatioByProduct[product.id];
          else state.variantAspectRatioByProduct[product.id] = originalAR;
          state.cropZoom = originalCropZoom;
        }
        listEl.removeEventListener("click", onListClick);
        if (swatchesEl) swatchesEl.removeEventListener("click", onSwatchClick);
        if (sizeChipsEl) sizeChipsEl.removeEventListener("click", onSizeChipClick);
        modal.removeEventListener("click", onExtraAxisClick);
        continueBtn.removeEventListener("click", onContinueClick);
        if (addBtn) addBtn.removeEventListener("click", onAddToCartClick);
        closeBtn.removeEventListener("click", onCancel);
        backdrop.removeEventListener("click", onCancel);
        document.removeEventListener("keydown", onKey);
        if (_releaseFocusTrap) { _releaseFocusTrap(); _releaseFocusTrap = null; }
      }
      function onCancel() { _close(true); }
      function onContinueClick() {
        // Commit the picker's pending variant. selectedVariantByProduct is
        // already set; clear pending and reset _close so it doesn't restore.
        state.selectedVariantByProduct[product.id] = pendingVariantId;
        state.pendingVariantByProduct[product.id] = undefined;
        _close(false);
        if (onContinue) onContinue();
        // (Data-credits popup now fires from commitProductSelection — the
        // single editor-entry chokepoint — so it covers the mug colour
        // chooser path too. No need to trigger it here.)
      }
      // "Add to cart": same commit as Continue, then straight into the buy
      // flow so the editor can be skipped entirely.
      //
      // Deliberately reuses onContinue rather than hand-rolling a headless
      // initializer. That path (commitProductSelection → commitImageChoice →
      // _continueOpenEditor) is what sets state.cropRatio from the variant's
      // aspect, applies the cropZoom/vignette defaults, calls renderCanvas(),
      // and kicks _prewarmIntegratedHq() so the print render is already in
      // flight by the time checkout asks for it. Duplicating that here would
      // drift.
      //
      // setTimeout, NOT requestAnimationFrame: commitImageChoice defers
      // _continueOpenEditor with setTimeout(fn), so this queues behind it by
      // FIFO and the editor state is fully initialized before checkout runs.
      // rAF is suspended on a backgrounded tab, which is exactly how the two
      // previous checkout deadlocks in this file happened.
      function onAddToCartClick() {
        state.selectedVariantByProduct[product.id] = pendingVariantId;
        state.pendingVariantByProduct[product.id] = undefined;
        _close(false);
        // Say what is about to happen. This button does not drop an item
        // into a visible on-page cart: it closes the modal, opens the
        // editor, and starts the print-quality gate, which can sit in a
        // render queue for a while before handing off to Shopify. With no
        // announcement the screen-reader run (persona panel, 2026-08-18)
        // pressed "Add to cart", landed on an editor showing "QUEUED",
        // found no cart indicator anywhere, and could not tell whether
        // anything had been added at all. showToast also writes to
        // #statusRegion (aria-live=polite), so this is heard, not just seen.
        try {
          showToast("Preparing your print file — we'll take you to secure checkout when it's ready.", "info");
        } catch (_eToast) {}
        if (onContinue) onContinue();
        setTimeout(function () { _startBuyFlow(product); }, 0);
      }
      function onListClick(e) {
        var tile = e.target.closest(".confirm-variant-tile");
        if (!tile) return;
        e.preventDefault();
        _selectInModal(parseInt(tile.dataset.variantId, 10));
      }
      function onSwatchClick(e) {
        var sw = e.target.closest(".confirm-color-swatch");
        if (!sw) return;
        e.preventDefault();
        _onSwatchClick(sw.dataset.hex);
      }
      function onSizeChipClick(e) {
        var chip = e.target.closest(".confirm-size-chip");
        if (!chip) return;
        e.preventDefault();
        _onSizeChipClick(chip.dataset.size);
      }
      // Delegated click handler for extra colour-axis swatches (the
      // wall-clock "Hand color" row, etc.). Each swatch carries
      // data-axis-value; its row carries data-axis-key.
      function onExtraAxisClick(e) {
        var sw = e.target.closest(".confirm-color-swatch[data-axis-value]");
        if (!sw) return;
        var row = sw.closest("[data-axis-key]");
        if (!row) return;
        e.preventDefault();
        _onExtraAxisClick(row.dataset.axisKey, sw.dataset.axisValue);
      }
      function onKey(e) {
        if (e.key === "Escape") onCancel();
        else if (e.key === "Enter") { e.preventDefault(); onContinueClick(); }
      }

      listEl.addEventListener("click", onListClick);
      if (swatchesEl) swatchesEl.addEventListener("click", onSwatchClick);
      if (sizeChipsEl) sizeChipsEl.addEventListener("click", onSizeChipClick);
      // Delegated listener for extra-axis swatches (clock hands, etc.).
      // Bound to the modal panel so it covers the dynamically-injected
      // confirmSelectExtraAxes container.
      modal.addEventListener("click", onExtraAxisClick);
      continueBtn.addEventListener("click", onContinueClick);
      if (addBtn) addBtn.addEventListener("click", onAddToCartClick);
      closeBtn.addEventListener("click", onCancel);
      backdrop.addEventListener("click", onCancel);
      document.addEventListener("keydown", onKey);
      // Browser back while the variant modal is open should close the
      // modal AND release the scroll lock (reviewer M5: without this,
      // popstate would leave `html { overflow: hidden }` applied on a
      // step where the modal element is hidden, leaving the page
      // unscrollable). Listener is removed in _close above.
      window.addEventListener("popstate", onCancel);
      // Push a history entry for the modal so browser-back closes IT
      // first instead of navigating away from the page entirely
      // (persona-sweep finding). _close pops via popstate, which would
      // navigate further back — we don't want that, so only push when
      // the current state isn't already a modal entry.
      try {
        if (!history.state || history.state._modal !== "variant") {
          history.pushState({ _modal: "variant" }, "", location.href);
        }
      } catch (_e) {}

      modal.classList.remove("hidden");
      // Lock the page scroll while the modal is open so background
      // content can't slide under the user. Stash the current overflow
      // and restore it on close. (Closer is wired below as `onCancel`.)
      // Also mark body.modal-open so the feedback-fab CSS can hide
      // itself (it sits at z 9990 and otherwise bleeds over modals).
      try {
        document.documentElement.dataset._prevOverflow = document.documentElement.style.overflow || "";
        document.documentElement.style.overflow = "hidden";
        document.body.classList.add("modal-open");
      } catch (_e) {}
      _bootstrap();
      // Focus trap: Tab cycles within the modal, Escape dismisses,
      // and the previously-focused element is restored on close.
      // installModalFocusTrap already handles touch-device skip and
      // first-element focus, so we don't need the separate
      // continueBtn.focus() timeout below for the keyboard path.
      _releaseFocusTrap = installModalFocusTrap(modal, { onEscape: onCancel });
      // Continue button focus on desktop is the convenience landing
      // — the focus trap already focuses the first focusable
      // (typically the close-X), but for desktop UX we'd prefer the
      // user's Enter to commit the picker. Override.
      var _isTouch = ('ontouchstart' in window) ||
                     (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
      if (!_isTouch) {
        setTimeout(function() { continueBtn.focus(); }, 40);
      }
    }

    function escapeHtmlSimple(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    // ───────────────────────────────────────────────────────────────
    // Feedback widget — moved to ./feedback.js as step 5 of the
    // module split. The widget is self-contained (zero state.X
    // reads), so the extraction is a thin deps-injection wrapper:
    // the five helpers it borrows from this file are passed in via
    // setupFeedback({…}). When those helpers themselves migrate to
    // modules, the import path here changes but the contract stays.
    // ───────────────────────────────────────────────────────────────
    setupFeedback({
      installModalFocusTrap: installModalFocusTrap,
      addToSessionCatalog:   addToSessionCatalog,
      makeProductFromRequest: makeProductFromRequest,
      renderProducts:        renderProducts,
      showToast:             showToast,
    });

// HOLIDAY-BANNER-BEGIN (self-contained; api/scripts/test_holiday_banner.mjs reads this block)
// Date-gated banner. Windows are America/Denver wall-clock strings, compared as
// strings. Hidden outside every window. ?bannerNow=YYYY-MM-DDTHH:MM:SS overrides
// the clock for checking. Text goes in with textContent only. A window may carry
// a link (href, label), added as an <a> after the text: the gift card window
// links the Shopify gift card product (Gilly, 2026-12-14).
(function () {
  var WINDOWS = [
    { from: "2026-11-27T00:00:00", to: "2026-12-04T23:59:59",
      text: "20% off everything through Friday, Dec 4. Order by then for Christmas delivery in the US." },
    { from: "2026-12-05T00:00:00", to: "2026-12-24T23:59:59",
      text: "Too late for a print by Christmas? Give a gift card and let them choose their day.",
      link: { href: "https://shop.myheliogram.com/products/my-heliogram-gift-card?utm_source=myheliogram&utm_medium=banner&utm_campaign=holiday26&utm_content=store", label: "Buy a gift card" } },
  ];
  function denverNow(date) {
    var p = {};
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Denver", hourCycle: "h23", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
    return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute + ":" + p.second;
  }
  function bannerFor(now) {
    for (var i = 0; i < WINDOWS.length; i++) {
      if (now >= WINDOWS[i].from && now <= WINDOWS[i].to) return WINDOWS[i];
    }
    return null;
  }
  function showHolidayBanner() {
    var el = document.getElementById("holidayBanner");
    if (!el) return;
    var now = null;
    try { now = new URLSearchParams(location.search).get("bannerNow"); } catch (e) {}
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(now || "")) now = denverNow(new Date());
    var w = bannerFor(now);
    if (!w) { el.hidden = true; return; }
    el.textContent = w.text;
    if (w.link) {
      var a = document.createElement("a");
      a.className = "holiday-banner-link";
      a.href = w.link.href;
      a.textContent = w.link.label;
      el.appendChild(document.createTextNode(" "));
      el.appendChild(a);
    }
    el.hidden = false;
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showHolidayBanner);
  else showHolidayBanner();
})();
// HOLIDAY-BANNER-END

// The workflow breadcrumb (step pills + Start over) is fixed at the top of the
// window, so while the holiday banner is on screen it sat on top of the
// banner's text (Gilly, 2026-12-01). Publish how far the banner reaches into
// the viewport as --holiday-banner-offset; the breadcrumb's CSS adds it to its
// top, so it rides just under the banner and returns to the top once the
// banner scrolls away. Zero while the banner is hidden.
(function () {
  var root = document.documentElement;
  var last = -1;
  function update() {
    var el = document.getElementById("holidayBanner");
    var h = el && !el.hidden ? Math.max(0, Math.round(el.getBoundingClientRect().bottom)) : 0;
    if (h === last) return;
    last = h;
    root.style.setProperty("--holiday-banner-offset", h + "px");
  }
  window.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", update);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", update);
  else update();
})();
