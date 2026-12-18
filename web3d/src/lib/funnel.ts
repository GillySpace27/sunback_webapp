import { API_BASE } from "./handoff";

// Counts one "home_view" in the sales funnel (api/funnel_routes.py) when the
// film loads: no cookie and no visitor id, so it counts visitors who decline
// analytics too. App.tsx imports this module, so it runs once per page load.
// Operator devices (the store's ?operator=1 sets sa_stats_optout) are not
// counted. Failure is silent: a lost count never affects the film.
function optedOut(): boolean {
  try {
    return localStorage.getItem("sa_stats_optout") === "1";
  } catch {
    return false;
  }
}

if (!optedOut()) {
  try {
    fetch(`${API_BASE}/api/funnel/step`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step: "home_view" }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // fetch unavailable: nothing to count
  }
}
