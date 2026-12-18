import { create } from "zustand";
import type { Texture } from "three";
import { DEFAULT_CHANNEL } from "./data/wavelengths";

export type Quality = "high" | "medium" | "low";
export type TexStatus = "idle" | "loading" | "ready" | "error";

// Stand-in ceiling until /api/data_frontier answers, matching the value the
// store falls back to. JSOC's ingest lag drifts, so this is deliberately
// pessimistic: better to offer one fewer day than to offer a day with no data.
//
// Computed from UTC midnight of "today", not from Date.now() sliced through
// toISOString(): Date.now() is a LOCAL instant, so in any UTC-negative
// timezone an evening rolls it into the next UTC calendar day before the -7d
// subtraction even runs, so "today-7" silently becomes "today-6": exactly
// the 2026-08-09-vs-2026-08-08 mismatch the audit caught. Building the UTC
// midnight explicitly first keeps the whole computation in one calendar.
function utcTodayMinusDays(days: number): string {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(utcMidnight - days * 864e5).toISOString().slice(0, 10);
}
// 14 days, not 7: on 2026-12-18 the archive lagged 8 days, so a today-7
// stand-in offered (and, when the frontier fetch timed out, defaulted to) a
// day with no data yet. lib/frontier.ts retries, so this only holds briefly.
const CONSERVATIVE_LATEST = utcTodayMinusDays(14);

// Last-known frontier, cached across visits so a fresh load doesn't have to
// sit on the static, deliberately-stale CONSERVATIVE_LATEST until
// /api/data_frontier answers again. lib/frontier.ts fetches on module import
// and writes this cache whenever that fetch succeeds; here we only read it,
// once, to seed the store's initial state. A TTL keeps a week-old cache from
// outliving its usefulness (the real frontier drifts day to day).
const FRONTIER_CACHE_KEY = "heliograph.frontier.v1";
const FRONTIER_TTL_SECONDS = 24 * 3600; // ~1 day: about how often the real frontier moves

type FrontierCache = { earliest: string; latest: string; fetchedAt: number; ttlSeconds: number };

function readFrontierCache(): FrontierCache | null {
  try {
    const raw = localStorage.getItem(FRONTIER_CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Partial<FrontierCache>;
    if (!c.earliest || !c.latest || !c.fetchedAt || !c.ttlSeconds) return null;
    if (Date.now() - c.fetchedAt > c.ttlSeconds * 1000) return null; // expired
    return c as FrontierCache;
  } catch {
    return null; // localStorage unavailable (private browsing) or corrupt JSON
  }
}

// Called by lib/frontier.ts wherever the live /api/data_frontier fetch
// actually succeeds, so the next visit can seed warm instead of conservative.
export function writeFrontierCache(earliest: string, latest: string) {
  try {
    const c: FrontierCache = { earliest, latest, fetchedAt: Date.now(), ttlSeconds: FRONTIER_TTL_SECONDS };
    localStorage.setItem(FRONTIER_CACHE_KEY, JSON.stringify(c));
  } catch {
    /* private browsing / storage full; the live value still applies this session */
  }
}

const frontierCache = readFrontierCache();
const INITIAL_MIN_DATE = frontierCache?.earliest || "2010-05-15";
const INITIAL_MAX_DATE = frontierCache?.latest || CONSERVATIVE_LATEST;

type State = {
  // 0..1 scroll progress across the whole film. Single source of truth.
  progress: number;
  setProgress: (p: number) => void;

  // MH-18: store product id the visitor arrived with (?p=), so "Back to my
  // order" can return to it. Shape-checked by validProductId; the store
  // validates it against its catalogue.
  productId: string | null;
  setProductId: (id: string | null) => void;

  // selected wavelength (index into CHANNELS)
  channel: number;
  setChannel: (i: number) => void;
  // Change the displayed channel WITHOUT claiming the visitor chose it. The
  // film stages the aperture beat on a coronal channel (see AUTO_STAGE_CHANNEL)
  // so the beat whose whole job is "one Sun, eight kinds of light" actually
  // demonstrates it; that must not silence the "keep scrolling" nudge or
  // override a real preference, both of which hang off channelChosen.
  stageChannel: (i: number) => void;

  // Which treatment is on screen. "raw" is the instant Helioviewer frame;
  // "rhef" is the FITS-derived, radially-equalised one. RHEF cannot be done on
  // the JP2: it is already byte-scaled, display-stretched and colour-mapped, so
  // the off-disk intensities RHEF equalises have been destroyed before we ever
  // receive the file. It therefore arrives on a slower, separate path.
  // Time-lapse of the visitor's day: a sequence of real frames a few hours
  // apart. Off by default — it is N extra fetches per identity, and the film
  // must stay fast for someone who just wants a print.
  timelapse: boolean;
  setTimelapse: (v: boolean) => void;
  sequence: unknown[];
  setSequence: (t: unknown[]) => void;

  // Sky guide: constellation figures + the naked-eye planets. Clicking the
  // empty sky turns it on, so the annotation is discovered by poking at the
  // thing being annotated rather than through a legend.
  // The sky annotations, split into three independent layers (2026-08-24).
  // They were one `skyGuide` boolean, which meant "constellations AND planets,
  // together, or nothing" — and stars were never optional at all. Splitting
  // them is what lets the HUD offer them as separate settings.
  showStars: boolean;
  showConstellations: boolean;
  showPlanets: boolean;
  setShowStars: (v: boolean) => void;
  setShowConstellations: (v: boolean) => void;
  setShowPlanets: (v: boolean) => void;
  // Compound: "annotations on/off" as one gesture. The canvas sky-click, the
  // opening demonstration and the plate's ?guide=1 all mean this rather than
  // any single layer, so they keep one call instead of three. There is no
  // `skyGuide` FIELD — see the skyGuideOn selector below; a stored boolean
  // beside the three layers would be a second source of truth for the same
  // fact, and the two would drift the moment one layer was toggled alone.
  setSkyGuide: (v: boolean) => void;
  // Constellation ARTWORK (the 1824 Urania's Mirror cards) and the name
  // labels, as their own layers — art is heavy and figurative, labels are
  // light and textual, and wanting one is not wanting the other.
  showArt: boolean;
  showLabels: boolean;
  // RA/Dec graticule + the ecliptic track the date-drag scrubs along. Its own
  // layer because it is scaffolding, not sky: someone who wants the figures
  // rarely wants coordinate lines behind them, and vice versa.
  showGrid: boolean;
  setShowGrid: (v: boolean) => void;
  setShowArt: (v: boolean) => void;
  setShowLabels: (v: boolean) => void;
  // Flat print vs the Sun as a body in space. A PURCHASE setting, not a render
  // mode: the film is already dimensional, so this decides which row of the
  // store's handoff quad the visitor arrives on, carried in the deep link.
  form: "flat" | "dimensional";
  setForm: (f: "flat" | "dimensional") => void;
  // True once the visitor has worked the guide themselves, by either route.
  // The opening demonstration must never fight a real choice.
  skyGuideTouched: boolean;

  // Rainbow: 171/193/211 RHEF frames composited to R/G/B in the shader.
  rainbow: boolean;
  setRainbow: (v: boolean) => void;
  rainbow3: unknown[];
  setRainbow3: (t: unknown[]) => void;
  rainbowStatus: "idle" | "loading" | "ready" | "error";
  setRainbowStatus: (s: "idle" | "loading" | "ready" | "error") => void;

  look: "raw" | "rhef";
  setLook: (l: "raw" | "rhef") => void;
  rhefTexture: unknown | null;
  rhefStatus: "idle" | "loading" | "ready" | "error";
  setRhefTexture: (t: unknown | null) => void;
  setRhefStatus: (s: "idle" | "loading" | "ready" | "error") => void;
  // has the visitor explicitly picked a wavelength yet? drives the "keep
  // scrolling to continue" nudge once they've made a first choice
  channelChosen: boolean;

  // the image identity date/time (fed to the Helioviewer texture + deep link)
  date: string; // YYYY-MM-DD, or "" when the visitor has cleared the field
  // The only committer: validates before touching state. Commits d when it's
  // non-empty and within [minDate, maxDate]; commits "" when the caller
  // clears the field (so the UI can gate on an explicit "nothing chosen").
  // An out-of-range non-empty d is rejected rather than silently dropped:
  // dateRejectReason is set so DateField can tell the visitor why.
  setDate: (d: string) => void;
  // Selectable range. The store already tracks the archive's real frontier via
  // /api/data_frontier because JSOC's ingest lag drifts (7 days measured
  // 2026-08-09, 8 days on 2026-08-15) and a hardcoded guess once let a beta
  // tester pick a date with no data. The experience used `today` as its
  // ceiling and now-3d as its default, so it was handing the store dates the
  // store cannot fulfil — including, by default, on every fresh visit.
  minDate: string;
  maxDate: string;
  // Applies the real frontier and pulls the selection back inside it.
  setFrontier: (earliest: string | null, latest: string | null) => void;
  // has the visitor explicitly picked a date yet? drives the soft "nudge"
  // (pulsing prompt/arrow) on the opening beat until they do
  dateChosen: boolean;
  // True while a horizontal sky-drag is actively changing the date. The Sun
  // and sky click handlers consult it so the END of a drag is not also read as
  // a tap on whatever happened to be under the finger. See useDateDrag.
  dateDragging: boolean;
  // False until the archive's real bounds are known one way or the other:
  // either lib/frontier.ts's fetch resolved (setFrontier ran) or it failed/
  // timed out (frontierReady is set directly). Texture loaders gate on this
  // so nothing fires a request against the conservative guess and 404s.
  frontierReady: boolean;
  time: string; // HH:MM, currently always "12:00" (no per-day time picker yet)

  // Why the committed date isn't what the visitor last typed/expected: either
  // setDate just rejected an out-of-range value, or setFrontier just clamped
  // an already-chosen date out from under them. Null when there's nothing to
  // explain. DateField renders this near the field; cleared on the next
  // successful setDate or as soon as the visitor starts typing again.
  dateRejectReason: string | null;
  clearDateRejectReason: () => void;

  // the real SDO/AIA texture for the CURRENT identity (null => procedural
  // fallback); status drives loading/error affordances. Never show a stale
  // texture for a different date — the loader nulls it on identity change.
  currentTexture: Texture | null;
  setTexture: (t: Texture | null) => void;
  texStatus: TexStatus;
  setTexStatus: (s: TexStatus) => void;

  // Every wavelength of the SAME instant, indexed like CHANNELS. Loaded up
  // front rather than at the aperture beat (see useWheelTextures) because the
  // film opens on one of them and the aperture beat CYCLES all of them —
  // neither works if they arrive one at a time as the beat plays.
  wheelTextures: (Texture | null)[];
  setWheelTextures: (t: (Texture | null)[]) => void;

  // adaptive quality tier, driven by PerformanceMonitor
  quality: Quality;
  setQuality: (q: Quality) => void;

  reducedMotion: boolean;
  setReducedMotion: (v: boolean) => void;

  // programmatic scroll (wired to Lenis) so the timeline arrows can jump beats
  scrollToProgress: (p: number) => void;
  setScrollToProgress: (fn: (p: number) => void) => void;
};

// ponytail: refs/useFrame read these; components subscribe only where a
// re-render is actually wanted (UI overlays), not in the render loop.
export const useStore = create<State>((set, get) => ({
  progress: 0,
  setProgress: (p) => set({ progress: p }),
  productId: null,
  setProductId: (id) => set({ productId: id }),

  channel: DEFAULT_CHANNEL,
  setChannel: (i) => set({ channel: i, channelChosen: true }),
  stageChannel: (i) => set({ channel: i }),
  channelChosen: false,

  timelapse: false,
  setTimelapse: (v) => set({ timelapse: v }),
  sequence: [],
  // Disposes what it replaces. The time-lapse holds six 1024-square textures
  // (~24 MB), and it reloads on every date AND wavelength change, so simply
  // swapping the array left the old GPU allocations live with nothing
  // referencing them — a visitor exploring a dozen dates leaked a couple of
  // hundred MB of VRAM. Only frames absent from the incoming array are freed,
  // since the loader publishes the sequence incrementally as frames arrive and
  // therefore passes back textures it is still using.
  setSequence: (t) =>
    set((st) => {
      const keep = new Set(t);
      for (const old of st.sequence) {
        if (keep.has(old)) continue;
        const tex = old as { dispose?: () => void };
        if (typeof tex?.dispose === "function") tex.dispose();
      }
      return { sequence: t };
    }),

  showStars: true,          // the sky is the backdrop; off is the exception
  showConstellations: false,
  showPlanets: false,
  setShowStars: (v) => set({ showStars: v }),
  setShowConstellations: (v) => set({ showConstellations: v, skyGuideTouched: true }),
  setShowPlanets: (v) => set({ showPlanets: v, skyGuideTouched: true }),
  setSkyGuide: (v) =>
    set({ showConstellations: v, showPlanets: v, skyGuideTouched: true }),
  showArt: false,
  showLabels: false,
  showGrid: false,
  setShowArt: (v) => set({ showArt: v, skyGuideTouched: true }),
  setShowLabels: (v) => set({ showLabels: v, skyGuideTouched: true }),
  setShowGrid: (v) => set({ showGrid: v, skyGuideTouched: true }),
  form: "flat",
  setForm: (f) => set({ form: f }),
  skyGuideTouched: false,

  rainbow: false,
  setRainbow: (v) => set({ rainbow: v }),
  rainbow3: [],
  // disposes what it replaces, same reason as setSequence above
  setRainbow3: (t) =>
    set((st) => {
      const keep = new Set(t);
      for (const old of st.rainbow3) {
        if (keep.has(old)) continue;
        const tex = old as { dispose?: () => void };
        if (typeof tex?.dispose === "function") tex.dispose();
      }
      return { rainbow3: t };
    }),
  rainbowStatus: "idle",
  setRainbowStatus: (s2) => set({ rainbowStatus: s2 }),

  look: "raw",
  setLook: (l) => set({ look: l }),
  rhefTexture: null,
  rhefStatus: "idle",
  setRhefTexture: (t) => set({ rhefTexture: t }),
  setRhefStatus: (st) => set({ rhefStatus: st }),

  // Seeded from a warm frontier cache when one exists (see readFrontierCache
  // above); otherwise the conservative static fallback, same stand-in the
  // store uses until /api/data_frontier answers. now-3d was inside JSOC's
  // ingest lag, so the pre-filled date was itself unfulfillable.
  date: INITIAL_MAX_DATE,
  setDate: (d) => {
    if (d === "") {
      set({ date: "", dateChosen: true, dateRejectReason: null });
      return;
    }
    const { minDate, maxDate } = get();
    if (d < minDate || d > maxDate) {
      // too recent (inside JSOC's ingest lag) vs. before the mission's own
      // archive start are different problems; say which one this is
      const reason =
        d > maxDate
          ? `Our archive reaches ${maxDate}; recent observations can take about a week to arrive.`
          : `Our archive starts ${minDate}.`;
      set({ dateRejectReason: reason });
      return;
    }
    set({ date: d, dateChosen: true, dateRejectReason: null });
  },
  minDate: INITIAL_MIN_DATE,
  maxDate: INITIAL_MAX_DATE,
  setFrontier: (earliest, latest) =>
    set((s) => {
      const minDate = earliest || s.minDate;
      const maxDate = latest || s.maxDate;
      // Nobody's chosen a date yet, so keep the default TRACKING the frontier
      // exactly rather than merely clamping it from above: a later, laxer
      // answer should pull the default forward too, not leave it pinned to
      // the first (possibly stale) guess. Once chosen, clamp on both ends
      // (a narrower earliest can invalidate a pick just as a lower latest can).
      const date = !s.dateChosen && latest ? latest : clampToRange(s.date, minDate, maxDate);
      // A narrower frontier landing mid-session can silently move a date the
      // visitor already committed to: tell them rather than let the field
      // just change under them.
      const rejectPatch =
        s.dateChosen && date !== s.date
          ? { dateRejectReason: `We had to adjust your date to ${date}; the archive doesn't have ${s.date} yet.` }
          : {};
      return { minDate, maxDate, date, frontierReady: true, ...rejectPatch };
    }),
  dateChosen: false,
  dateDragging: false,
  frontierReady: false,
  time: "12:00",

  dateRejectReason: null,
  clearDateRejectReason: () => set({ dateRejectReason: null }),

  currentTexture: null,
  setTexture: (t) => set({ currentTexture: t }),
  wheelTextures: [],
  setWheelTextures: (t) => set({ wheelTextures: t }),
  texStatus: "idle",
  setTexStatus: (s) => set({ texStatus: s }),

  quality: "high",
  setQuality: (q) => set({ quality: q }),

  reducedMotion: false,
  setReducedMotion: (v) => set({ reducedMotion: v }),

  scrollToProgress: () => {},
  setScrollToProgress: (fn) => set({ scrollToProgress: fn }),
}));

// Clamp a date into [min, max] on both ends: setFrontier's own helper, kept
// standalone so the branch above stays readable.
function clampToRange(d: string, min: string, max: string): string {
  if (max && d > max) return max;
  if (min && d < min) return min;
  return d;
}

// Derived, not stored: true when the committed date is non-empty and falls
// "Is any sky annotation showing?" Derived rather than stored, so it can never
// disagree with the layers it summarises. Used by the canvas sky-click (which
// toggles everything off if anything is on) and the opening demonstration.
export function skyGuideOn(s: State): boolean {
  return s.showConstellations || s.showPlanets || s.showArt || s.showLabels || s.showGrid;
}

// within the current [minDate, maxDate] window. Read via `useStore(dateValid)`
// so every CTA gates on one definition instead of re-deriving the check.
export function dateValid(s: State): boolean {
  return s.date !== "" && s.date >= s.minDate && s.date <= s.maxDate;
}

// Center progress of each space — where its copy peaks; the arrows jump here.
export function spaceCenters(): number[] {
  return SPACES.map((s, i) => {
    const end = i + 1 < SPACES.length ? SPACES[i + 1].start : 1;
    return (s.start + end) / 2;
  });
}

// The best-framed moment of each of the eight beats, in order. The timeline arrows
// step through THESE (not the geometric slice centers) so the whole film — every
// beat at its intended composition — is reachable scroll-free. Keep in sync with
// the camera dwell + copy peaks (aperture peaks at its start, Earth after it slides
// in, the print once materialized, etc.).
// The last stop is 0.99, not 0.965: the gallery beat's camera is already at its
// final control point from 0.93 (easedParam saturates at the last space), so
// moving the rest position down the page costs no camera motion at all and
// lands the visitor on the film's closing card instead of just above it.
// 0.16 (the old "surface" beat) is gone: Gilly, 2026-12-15, the date on the
// first frame now hands straight to the wavelength wheel.
export const BEAT_STOPS = [0.02, 0.235, 0.45, 0.585, 0.69, 0.82, 0.885, 0.99];

// ?at=<index> deep links were written against the NINE-beat film, and the
// store's "see it dimensional" link (api/solar-archive.js, frozen) still sends
// at=1 for the surface beat. Indices are read against this legacy table so no
// link that already exists lands one beat late; old 1 (surface) maps to the
// wavelength wheel, the beat that now follows the first frame.
export const AT_STOPS = [BEAT_STOPS[0], BEAT_STOPS[1], ...BEAT_STOPS.slice(1)];

// Dev-only handle for driving progress in tests (stripped from prod builds),
// EXCEPT in ?plate=1 mode: render-plate.mjs — the print-master renderer, run
// against a real production build by render-service — drives date/channel
// and polls texStatus/rhefStatus through this exact handle. Without it a
// prod-build plate render silently spins until its own timeout.
const isPlateMode =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("plate") === "1";
if ((import.meta.env.DEV || isPlateMode) && typeof window !== "undefined") {
  (window as unknown as { __store?: unknown }).__store = useStore;
}

// The eight spaces, as progress thresholds. Ordered as one journey home: the
// Sun (hero -> choose the light), then out across the dark to Earth lit
// by a sunbeam, then DOWN to the surface (the same star, from your own backyard
// sky), then in backwards through a window to the home where the print
// materializes on the wall. Aperture sits BEFORE the crossing so you aim the
// instrument at the Sun before leaving it. The crossing dwells long so the
// god-ray reaching Earth gets a beat to breathe before you land.
export const SPACES = [
  { key: "threshold", start: 0.0 },
  // "surface" (0.10, "The light that lit your day.") was removed on
  // 2026-12-15 (Gilly: the second beat confused people). Every later start is
  // unchanged, so the threshold slice simply runs on to 0.22 and the many
  // progress literals keyed to the aperture window (0.19, 0.205, 0.22, 0.30)
  // still mean what they meant.
  { key: "aperture", start: 0.22 },
  { key: "crossing", start: 0.37 },
  { key: "sky", start: 0.53 },
  { key: "darkroom", start: 0.64 },
  { key: "room", start: 0.74 },
  { key: "gift", start: 0.84 },
  // pan right from the wall print to a small gallery of products, all bearing
  // the same Sun — the "make one on anything" beat
  { key: "gallery", start: 0.93 },
] as const;

export type SpaceKey = (typeof SPACES)[number]["key"];

// Scroll progress that lands inside a space (MH-18: ?space=room), or null for
// an unknown key. A little past the start so the space's own beat is showing.
export function spaceProgress(key: string | null): number | null {
  const s = SPACES.find((x) => x.key === key);
  return s ? s.start + 0.01 : null;
}

export function spaceAt(progress: number): SpaceKey {
  let key: SpaceKey = SPACES[0].key;
  for (const s of SPACES) if (progress >= s.start) key = s.key;
  return key;
}
