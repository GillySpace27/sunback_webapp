import { useStore, writeFrontierCache } from "../store";
import { API_BASE } from "./handoff";

// Kicks off the archive-frontier fetch the moment this module is IMPORTED:
// App.tsx imports it at the top of its own module, so the request starts
// alongside the lazy Scene chunk instead of a render pass later, in a
// post-mount effect. JSOC's ingest lag drifts (8 days on 2026-08-15), so a
// hardcoded ceiling silently offers dates that cannot be rendered or printed;
// this is the one place that learns the real bounds and applies them via
// setFrontier. On success it also writes the localStorage cache the store
// reads at next load (see store.ts). Failure is silent: the conservative
// static bound already seeded in the store stands; frontierReady still
// flips either way, so texture loaders gated on it (see useSunTextureLoader,
// useWheelTextures) are never left waiting forever on a dead network.
// Up to four tries, 8 s each, 5/10/15 s apart. The first failure still flips
// frontierReady at once so loaders never wait on it; a later success applies
// via setFrontier, which moves an unchosen default date up to the real
// frontier. Before 2026-12-18 there was one try, so a single slow answer left
// the stand-in date in place for the whole visit.
const MAX_TRIES = 4;

function loadFrontier(attempt: number): void {
  fetch(`${API_BASE}/api/data_frontier`, { signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((f) => {
      const earliest: string | null = (f && f.earliest) || null;
      const latest: string | null = (f && f.latest) || null;
      if (!latest) throw new Error("no frontier");
      useStore.getState().setFrontier(earliest, latest);
      if (earliest) writeFrontierCache(earliest, latest);
    })
    .catch(() => {
      useStore.setState({ frontierReady: true });
      if (attempt < MAX_TRIES) setTimeout(() => loadFrontier(attempt + 1), 5000 * attempt);
    });
}

loadFrontier(1);
