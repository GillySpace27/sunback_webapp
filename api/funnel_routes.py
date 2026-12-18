"""
Sales funnel counts and alert emails for My Heliogram.

Counts how many visits reach each step on the way to an order, one number per
step per UTC day, with no cookie, no IP address and no visitor id stored. So
every visitor counts, not only the ones who accept the analytics banner (GA4
waits for that). The counts live in funnel_counts.json on the data volume.

Steps, in order (FUNNEL_PATH):
  home_view        the film at "/" loaded              (web3d/src/lib/funnel.ts)
  store_view       the flat store at "/store" loaded   (api/stats.js initStats)
  product_chosen   a product was taken into the editor
  buy_pressed      the Buy button was pressed
  checkout_ready   the Shopify checkout link came back
  checkout_opened  the buyer opened the Shopify checkout
  order_paid       Shopify's orders/paid webhook arrived (server side; needs
                   the webhook registered, see shopify_webhook_routes.py)
Failure step:
  checkout_failed  the checkout request failed in the browser

Endpoints (mounted under /api):
  POST /api/funnel/step            {"step": "<client step>"}; origin and rate
                                   gated like /api/stats/event. A
                                   checkout_failed step also sends an alert
                                   email, at most one an hour.
  GET  /api/funnel/admin/summary   ?days=14, admin key. Counts per day.
  POST /api/funnel/admin/digest    admin key. Emails one day's counts (the
                                   previous UTC day unless ?day=YYYY-MM-DD)
                                   with any drop-off warnings. Called daily by
                                   the Worker cron; sends once per day unless
                                   ?force=1.

Email goes through Resend, as feedback mail does: RESEND_API_KEY, the
recipient ALERT_EMAIL (falls back to FEEDBACK_NOTIFY_EMAIL) and the optional
RESEND_FROM. With either unset, nothing is sent and the reason is logged.
"""

import datetime
import json
import os
import re
import sys
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import requests
from fastapi import APIRouter, Header, HTTPException, Query, Request
from starlette.concurrency import run_in_threadpool

from api import settings
from api.feedback_routes import _check_admin_key, _data_dir
from api.security import _client_ip, enforce_origin, enforce_rate_limit

router = APIRouter(prefix="/funnel", tags=["Funnel"])

FUNNEL_PATH: Tuple[str, ...] = (
    "home_view", "store_view", "product_chosen", "buy_pressed",
    "checkout_ready", "checkout_opened", "order_paid",
)
CLIENT_STEPS = frozenset(FUNNEL_PATH[:-1] + ("checkout_failed",))
ALL_STEPS: Tuple[str, ...] = FUNNEL_PATH + ("checkout_failed",)

_KEEP_DAYS = 120
# Bounds the file and the damage of a flood that gets past the rate limit.
_DAILY_STEP_CAP = 50_000
_STEP_LIMIT = 30          # per IP per minute; a real visit sends a handful
_STEP_WINDOW = 60.0
_FAILURE_ALERT_EVERY_S = 3600
# A step with at least this many visits followed by a step with none is worth
# a warning in the digest. Estimated; tune with FUNNEL_ALERT_MIN.
_DEFAULT_ALERT_MIN = 5

_lock = threading.Lock()


def _log(msg: str) -> None:
    main = sys.modules.get("api.main")
    log = getattr(main, "log_to_queue", None) if main else None
    if callable(log):
        log(msg)
    else:
        print(msg, flush=True)


def _counts_file():
    return _data_dir() / "funnel_counts.json"


def _state_file():
    return _data_dir() / "funnel_alerts.json"


def _read_json(path) -> Dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_json(path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, sort_keys=True)
    os.replace(tmp, path)


def _today() -> str:
    return datetime.datetime.now(datetime.timezone.utc).date().isoformat()


def _excluded_ips() -> set:
    raw = settings.env("STATS_EXCLUDE_IPS", "").strip()
    return {ip.strip() for ip in raw.split(",") if ip.strip()}


def increment(step: str, day: Optional[str] = None) -> int:
    """Add one to `step` for `day` (today, UTC). Returns the new count."""
    if step not in ALL_STEPS:
        raise ValueError(f"unknown funnel step {step!r}")
    day = day or _today()
    with _lock:
        data = _read_json(_counts_file())
        days = data.get("days")
        if not isinstance(days, dict):
            days = {}
        row = days.get(day)
        if not isinstance(row, dict):
            row = {}
        n = int(row.get(step, 0))
        if n < _DAILY_STEP_CAP:
            n += 1
        row[step] = n
        days[day] = row
        for old in sorted(days)[:-_KEEP_DAYS]:
            del days[old]
        data["days"] = days
        _write_json(_counts_file(), data)
        return n


_SEEN_ORDERS_KEEP = 500


def record_paid_order(order_id: str) -> bool:
    """Count one order_paid for a Shopify order id, once: Shopify retries
    webhook deliveries, so the last few hundred counted ids are kept. Returns
    True when counted. Never raises: a counting failure must not break the
    webhook that called it."""
    try:
        oid = str(order_id)[:32]
        with _lock:
            state = _read_json(_state_file())
            seen = state.get("paid_orders")
            if not isinstance(seen, list):
                seen = []
            if oid in seen:
                return False
            seen.append(oid)
            state["paid_orders"] = seen[-_SEEN_ORDERS_KEEP:]
            _write_json(_state_file(), state)
        increment("order_paid")
        return True
    except Exception as e:
        _log(f"[funnel] could not count a paid order: {type(e).__name__}")
        return False


def counts(days: int = 14) -> Dict[str, Dict[str, int]]:
    """{day: {step: count}} for the most recent `days` days that have data."""
    data = _read_json(_counts_file()).get("days")
    if not isinstance(data, dict):
        return {}
    out = {}
    for day in sorted(data)[-max(1, days):]:
        row = data.get(day) if isinstance(data.get(day), dict) else {}
        out[day] = {s: int(row.get(s, 0)) for s in ALL_STEPS}
    return out


# ── Email ────────────────────────────────────────────────────────────

def _recipients() -> List[str]:
    raw = (settings.env("ALERT_EMAIL", "") or settings.env("FEEDBACK_NOTIFY_EMAIL", "")).strip()
    return [a.strip() for a in raw.split(",") if a.strip()]


def send_alert_email(subject: str, text: str) -> bool:
    """Plain-text email to the operator through Resend. Returns True when
    Resend accepted it. Logs only a status or an exception type, never the
    key, the address or the exception text."""
    api_key = settings.env("RESEND_API_KEY", "").strip()
    to = _recipients()
    if not api_key or not to:
        _log("[funnel] alert email skipped: RESEND_API_KEY or ALERT_EMAIL unset")
        return False
    from_addr = settings.env("RESEND_FROM", "").strip() or "My Heliogram <onboarding@resend.dev>"
    try:
        r = requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"from": from_addr, "to": to, "subject": subject[:200], "text": text},
            timeout=10,
        )
    except Exception as e:
        _log(f"[funnel] alert email failed: {type(e).__name__}")
        return False
    if r.status_code >= 400:
        _log(f"[funnel] alert email answered {r.status_code}")
        return False
    return True


def _claim(key: str, every_s: float, now: Optional[float] = None) -> bool:
    """True (and records the time) when `key` was not claimed in the last
    `every_s` seconds. Used to keep one kind of alert to one email an hour."""
    now = time.time() if now is None else now
    with _lock:
        state = _read_json(_state_file())
        last = float(state.get(key, 0) or 0)
        if now - last < every_s:
            return False
        state[key] = now
        _write_json(_state_file(), state)
        return True


def alert_checkout_failure() -> None:
    if not _claim("checkout_failed", _FAILURE_ALERT_EVERY_S):
        return
    today = counts(1).get(_today(), {})
    send_alert_email(
        "My Heliogram: a checkout failed",
        "A buyer pressed Buy and the checkout request failed in their browser.\n"
        f"Checkout failures so far today (UTC): {today.get('checkout_failed', 0)}.\n"
        "This email comes at most once an hour. The browser's own error goes to "
        "Sentry when the buyer accepted the analytics banner; the server log has the rest.\n",
    )


# ── Digest ───────────────────────────────────────────────────────────

def _alert_min() -> int:
    try:
        return max(1, int(settings.env("FUNNEL_ALERT_MIN", "") or _DEFAULT_ALERT_MIN))
    except ValueError:
        return _DEFAULT_ALERT_MIN


def warnings_for(row: Dict[str, int], order_webhook_on: bool) -> List[str]:
    """Plain-language warnings for one day's counts: a step that had at least
    FUNNEL_ALERT_MIN visits followed by a step that had none, and any checkout
    failure. order_paid is only judged when the paid-order webhook is set up,
    since without it the count is always zero."""
    out = []
    floor = _alert_min()
    path = FUNNEL_PATH if order_webhook_on else FUNNEL_PATH[:-1]
    for a, b in zip(path, path[1:]):
        if a == "home_view":
            continue  # people can open /store directly, so these two are not a chain
        if row.get(a, 0) >= floor and row.get(b, 0) == 0:
            out.append(f"{row.get(a, 0)} reached {a} but none reached {b}.")
    if row.get("checkout_failed", 0):
        out.append(f"{row['checkout_failed']} checkout(s) failed in the browser.")
    return out


def _webhook_on() -> bool:
    return bool(settings.env("SHOPIFY_WEBHOOK_SECRET", "").strip())


def digest_text(day: str, all_counts: Dict[str, Dict[str, int]]) -> Tuple[str, str]:
    row = all_counts.get(day) or {s: 0 for s in ALL_STEPS}
    start = (datetime.date.fromisoformat(day) - datetime.timedelta(days=6)).isoformat()
    week = {s: sum(r.get(s, 0) for d, r in all_counts.items() if start <= d <= day)
            for s in ALL_STEPS}
    warn = warnings_for(row, _webhook_on())
    lines = [f"My Heliogram funnel for {day} (UTC day)", ""]
    width = max(len(s) for s in ALL_STEPS)
    lines.append(f"{'step'.ljust(width)}  {'day':>6}  {'last 7 days':>11}")
    for s in ALL_STEPS:
        lines.append(f"{s.ljust(width)}  {row.get(s, 0):>6}  {week[s]:>11}")
    lines.append("")
    if not _webhook_on():
        lines.append("order_paid stays 0 until the Shopify orders/paid webhook is set up.")
    lines += (["Worth a look:"] + [f"- {w}" for w in warn]) if warn else ["Nothing looks broken."]
    lines += ["", "Counts have no cookies or visitor ids, so they include visitors who "
              "declined analytics, and some bots."]
    subject = f"My Heliogram {day}: {row.get('store_view', 0)} store visits, " \
              f"{row.get('order_paid', 0)} paid" + (" (needs a look)" if warn else "")
    return subject, "\n".join(lines) + "\n"


def send_digest(day: Optional[str] = None, force: bool = False) -> Dict[str, Any]:
    day = day or (datetime.datetime.now(datetime.timezone.utc).date()
                  - datetime.timedelta(days=1)).isoformat()
    if not force:
        with _lock:
            state = _read_json(_state_file())
            if state.get("digest_day") == day:
                return {"sent": False, "reason": "already sent", "day": day}
    all_counts = counts(8)
    subject, text = digest_text(day, all_counts)
    sent = send_alert_email(subject, text)
    if sent:
        with _lock:
            state = _read_json(_state_file())
            state["digest_day"] = day
            _write_json(_state_file(), state)
    return {"sent": sent, "day": day, "subject": subject}


# ── Routes ───────────────────────────────────────────────────────────

_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@router.post("/step")
async def record_step(entry: dict, request: Request) -> Dict[str, Any]:
    enforce_origin(request)
    enforce_rate_limit(request, "funnel_step", _STEP_LIMIT, _STEP_WINDOW)
    step = entry.get("step") if isinstance(entry, dict) else None
    if step not in CLIENT_STEPS:
        raise HTTPException(status_code=400, detail="Invalid step")
    if _client_ip(request) in _excluded_ips():
        return {"ok": True, "excluded": True}
    await run_in_threadpool(increment, step)
    if step == "checkout_failed":
        await run_in_threadpool(alert_checkout_failure)
    return {"ok": True}


@router.get("/admin/summary")
async def funnel_summary(
    days: int = Query(default=14, ge=1, le=_KEEP_DAYS),
    x_admin_key: Optional[str] = Header(default=None, alias="X-Admin-Key"),
) -> Dict[str, Any]:
    _check_admin_key(x_admin_key, None)
    data = await run_in_threadpool(counts, days)
    return {"steps": list(ALL_STEPS), "days": data}


@router.post("/admin/digest")
async def funnel_digest(
    day: Optional[str] = Query(default=None),
    force: bool = Query(default=False),
    x_admin_key: Optional[str] = Header(default=None, alias="X-Admin-Key"),
) -> Dict[str, Any]:
    _check_admin_key(x_admin_key, None)
    if day is not None and not _DAY_RE.match(day):
        raise HTTPException(status_code=400, detail="day must be YYYY-MM-DD")
    return await run_in_threadpool(send_digest, day, force)
