"""Checkout decouple, phases 1 and 3 (api/scripts/checkout_decouple_plan.md).

Phase 1: when CHECKOUT_DECOUPLE is on, the buyer reaches Shopify on the
preview image and the editor recipe (date, time, wavelength, look, edit
parameters) is saved here, keyed by the per-order Printify product id.

Phase 3: Shopify's orders/paid webhook lands in shopify_webhook_routes.py,
which calls process_order(). For every line item that has a recipe, the job
renders the time-integrated HQ print, composes it with print_compose, uploads
it to Printify, swaps the product's print image (every variant listed, or
Printify answers code 8251), checks the swap took, and only then sends the
held order to production.

Safety rules, all enforced below:
  - Printify manual order approval stays ON (Phase 0 interlock). An order
    found already past on-hold is never touched; the operator is alerted.
  - send_to_production runs only when every line item of the order was
    regenerated and the product's current image id equals the fresh upload.
  - Any failure leaves the order on hold, marks the record needs_recovery
    and alerts the operator. Nothing is ever produced from a preview.

State lives as small JSON files under settings.data_dir() so it survives a
restart: order_intents/<printify product id>.json and
order_regen/<shopify order id>.json.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
import re
import sys
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

try:  # one machine, one worker (fly.toml); the lock is belt and braces
    import fcntl
except ImportError:  # pragma: no cover - not on Windows dev boxes
    fcntl = None

import requests

from api import settings

# ── configuration ────────────────────────────────────────────────────
DEADMAN_HOURS = 6            # a non-final order older than this pages the operator
_FIND_ORDER_ATTEMPTS = 12    # Printify order sync after Shopify payment...
_FIND_ORDER_SLEEP_S = 150    # ...checked every 2.5 min, up to ~30 min
_MAX_ORDER_PAGES = 20        # Printify lists 10 orders per page
_KEEPALIVE_S = 60            # self-ping while a job runs (Fly scale-to-zero)
_DEADMAN_EVERY_S = 600       # dead-man scan cadence while the app is up
_FINAL = ("sent", "not_decoupled", "needs_recovery")
_HQ_PENDING_TAG = "hq-pending"  # every fast-checkout product carries it

_PFY_ID_RE = re.compile(r"^[a-f0-9]{24}$")
_SHOPIFY_ID_RE = re.compile(r"^[0-9]{1,20}$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TIME_RE = re.compile(r"^\d{2}:\d{2}$")
_WAVELENGTHS = (94, 131, 171, 193, 211, 304, 335, 1600, 1700, 4500)
_RECIPE_MAX_BYTES = 8192


def _truthy(name: str) -> bool:
    return (settings.env(name) or "").strip().lower() in ("1", "true", "yes", "on")


def webhook_secret() -> str:
    return (settings.env("SHOPIFY_WEBHOOK_SECRET") or "").strip()


def enabled() -> bool:
    """Decoupled checkout is offered only when the flag is on AND the paid-
    order webhook can be verified. Without the secret nothing could ever
    regenerate the print, so the flag alone never opens the fast path."""
    return _truthy("CHECKOUT_DECOUPLE") and bool(webhook_secret())


def verify_hmac(raw_body: bytes, header_value: str, secret: str) -> bool:
    """Shopify signs the raw body: base64(HMAC-SHA256(secret, body))."""
    if not secret or not header_value:
        return False
    digest = base64.b64encode(
        hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).digest()
    ).decode("ascii")
    return hmac.compare_digest(digest, header_value.strip())


def should_handle() -> bool:
    """The paid-order webhook acts when the fast path is on, and also when
    the flag was switched off after fast-checkout products were made: their
    paid orders still sit on hold and still need regenerating."""
    return bool(webhook_secret()) and (enabled() or has_intents())


def _log(msg: str) -> None:
    """Console plus the live log stream (main.log_to_queue) once the app is
    loaded. Never imports main itself, so this module stays light."""
    line = f"[order-regen] {msg}"
    m = sys.modules.get("api.main")
    fn = getattr(m, "log_to_queue", None) if m else None
    if callable(fn):
        try:
            fn(line)
            return
        except Exception:
            pass
    print(line, flush=True)


# ── recipe (Phase 1) ─────────────────────────────────────────────────
def clean_recipe(raw: Any) -> Optional[dict]:
    """The recipe as stored, or None when it is not one the server can
    rebuild. Conservative: anything unexpected means no fast path."""
    from api import print_compose
    if not isinstance(raw, dict):
        return None
    date = str(raw.get("date") or "")
    t = str(raw.get("time") or "12:00")
    look = raw.get("look")
    params = raw.get("params")
    try:
        wl = int(raw.get("wavelength"))
        variant_id = int(raw.get("variant_id"))
    except (TypeError, ValueError):
        return None
    if not _DATE_RE.match(date) or not _TIME_RE.match(t):
        return None
    try:
        datetime.fromisoformat(f"{date}T{t}:00")
    except ValueError:
        return None
    if wl not in _WAVELENGTHS or look not in ("raw", "rhef"):
        return None
    if not isinstance(params, dict) or not print_compose.supports_params(params):
        return None
    recipe = {"date": date, "time": t, "wavelength": wl, "look": look,
              "variant_id": variant_id, "params": params}
    if len(json.dumps(recipe)) > _RECIPE_MAX_BYTES:
        return None
    return recipe


def _dir(name: str) -> Path:
    d = settings.data_dir() / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def _write_json(path: Path, data: dict) -> None:
    tmp = path.with_suffix(path.suffix + f".{uuid.uuid4().hex}.tmp")
    tmp.write_text(json.dumps(data, indent=1, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path) -> Optional[dict]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def save_intent(printify_product_id: str, recipe: dict) -> None:
    if not _PFY_ID_RE.match(printify_product_id or ""):
        raise ValueError("bad Printify product id")
    rec = dict(recipe, printify_product_id=printify_product_id, saved_at=time.time())
    _write_json(_dir("order_intents") / f"{printify_product_id}.json", rec)


def load_intent(printify_product_id: str) -> Optional[dict]:
    if not _PFY_ID_RE.match(str(printify_product_id or "")):
        return None
    return _read_json(_dir("order_intents") / f"{printify_product_id}.json")


def has_intents() -> bool:
    return any(_dir("order_intents").glob("*.json"))


# ── order records ────────────────────────────────────────────────────
def _record_path(shopify_order_id: str) -> Path:
    if not _SHOPIFY_ID_RE.match(shopify_order_id or ""):
        raise ValueError("bad Shopify order id")
    return _dir("order_regen") / f"{shopify_order_id}.json"


def load_record(shopify_order_id: str) -> Optional[dict]:
    return _read_json(_record_path(shopify_order_id))


def _save_record(rec: dict) -> dict:
    rec["updated_at"] = time.time()
    _write_json(_record_path(rec["shopify_order_id"]), rec)
    return rec


def queue_record(shopify_order_id: str, order_name: str = "") -> dict:
    """Write the order's record before the webhook is acknowledged, so a
    restart between the answer and the job still leaves something for
    resume_unfinished() to pick up."""
    rec = load_record(shopify_order_id)
    if rec is None:
        rec = _save_record({"shopify_order_id": shopify_order_id, "order_name": order_name,
                            "created_at": time.time(), "status": "queued", "items": {}})
    return rec


def list_records() -> list:
    out = []
    for p in sorted(_dir("order_regen").glob("*.json")):
        r = _read_json(p)
        if r:
            out.append(r)
    return out


# ── operator alert ───────────────────────────────────────────────────
def _email_alert(text: str) -> None:
    """Email the operator through Resend, as feedback mail does. Needs
    RESEND_API_KEY and ALERT_EMAIL (comma-separated for several). Logs only a
    status or an exception type, never the key or the address."""
    key = (settings.env("RESEND_API_KEY") or "").strip()
    to = [a.strip() for a in (settings.env("ALERT_EMAIL") or "").split(",") if a.strip()]
    if not key or not to:
        return
    sender = (settings.env("RESEND_FROM") or "").strip() or "My Heliogram <onboarding@resend.dev>"
    try:
        r = requests.post("https://api.resend.com/emails",
                          headers={"Authorization": f"Bearer {key}"},
                          json={"from": sender, "to": to,
                                "subject": "My Heliogram order alert", "text": text},
                          timeout=10)
        if r.status_code >= 300:
            _log(f"alert email answered {r.status_code}")
    except Exception as e:
        _log(f"alert email failed ({type(e).__name__})")


def _alert(text: str) -> None:
    """Email the operator (_email_alert), and post to ORDER_ALERT_WEBHOOK_URL,
    else FEEDBACK_WEBHOOK_URL (a Slack incoming webhook). Each is skipped when
    unset. The text carries only ids and states this module wrote, never buyer
    details. Always logged."""
    _log(f"ALERT: {text}")
    _email_alert(text)
    url = ((settings.env("ORDER_ALERT_WEBHOOK_URL") or "").strip()
           or (settings.env("FEEDBACK_WEBHOOK_URL") or "").strip())
    if not url:
        return
    safe = re.sub(r"[<>|&*_`]", "", text)
    try:
        r = requests.post(url, json={"text": f"Heliogram order alert: {safe}"}, timeout=5)
        if r.status_code >= 300:
            _log(f"alert webhook answered {r.status_code}")
    except Exception as e:
        # The exception text can carry the webhook URL, which is a secret:
        # log the kind of failure only.
        _log(f"alert webhook failed ({type(e).__name__})")


def _fail(rec: dict, reason: str) -> dict:
    rec["status"] = "needs_recovery"
    rec["error"] = reason[:300]
    _save_record(rec)
    _alert(f"Shopify order {rec.get('order_name') or rec['shopify_order_id']} needs recovery, "
           f"left on hold in Printify, nothing sent to production. Reason: {reason[:200]}. "
           f"Retry: POST /api/shopify/admin/retry_regen?order_id={rec['shopify_order_id']}")
    return rec


def deadman_check() -> int:
    """Page once for every order that is neither finished nor failed after
    DEADMAN_HOURS (a crashed job, a restart mid-render). Returns how many."""
    n = 0
    now = time.time()
    for rec in list_records():
        if rec.get("status") in _FINAL or rec.get("deadman_alerted"):
            continue
        if now - float(rec.get("created_at") or now) > DEADMAN_HOURS * 3600:
            rec["deadman_alerted"] = True
            _save_record(rec)
            _alert(f"Shopify order {rec.get('order_name') or rec['shopify_order_id']} has been "
                   f"'{rec.get('status')}' for over {DEADMAN_HOURS} h. It is still on hold. "
                   f"Retry: POST /api/shopify/admin/retry_regen?order_id={rec['shopify_order_id']}")
            n += 1
    return n


# ── Printify calls (blocking; run in threads) ────────────────────────
def _pfy(method: str, path: str, **kw: Any) -> requests.Response:
    from api import printify_routes as pr
    return pr._printify_request(method, f"{settings.PRINTIFY_BASE}{path}",
                                headers=pr._headers(), timeout=kw.pop("timeout", 120), **kw)


def _shop() -> str:
    from api import printify_routes as pr
    return pr._shop_id()


def _find_printify_order(shopify_order_id: str, order_name: str) -> Optional[dict]:
    """The Printify order Shopify's sync created for this Shopify order,
    matched on metadata.shop_order_id (Printify API docs), with
    shop_order_label as a second key."""
    label = (order_name or "").lstrip("#")
    shop = _shop()
    for page in range(1, _MAX_ORDER_PAGES + 1):
        r = _pfy("GET", f"/shops/{shop}/orders.json?page={page}&limit=10", timeout=60)
        if r.status_code != 200:
            raise RuntimeError(f"Printify order list {r.status_code}")
        orders = (r.json() or {}).get("data") or []
        for o in orders:
            md = o.get("metadata") or {}
            sid = str(md.get("shop_order_id") or "")
            if sid:
                if sid == shopify_order_id:
                    return o
                continue  # an id that differs is another order, whatever its label
            if label and str(md.get("shop_order_label") or "").lstrip("#") == label:
                return o
        if len(orders) < 10:
            break
    return None


def _order_status(printify_order_id: str) -> str:
    r = _pfy("GET", f"/shops/{_shop()}/orders/{printify_order_id}.json", timeout=60)
    if r.status_code != 200:
        raise RuntimeError(f"Printify order GET {r.status_code}")
    return str((r.json() or {}).get("status") or "").lower()


def _get_product(product_id: str) -> dict:
    r = _pfy("GET", f"/shops/{_shop()}/products/{product_id}.json", timeout=60)
    if r.status_code != 200:
        raise RuntimeError(f"Printify product GET {r.status_code}")
    return r.json()


def swapped_print_areas(product: dict, new_image_id: str) -> list:
    """One print area covering EVERY variant (probe finding, code 8251),
    keeping the first area's placeholders and each image's placement, with
    every image id replaced by the fresh upload."""
    all_ids = [int(v["id"]) for v in (product.get("variants") or []) if "id" in v]
    areas = product.get("print_areas") or []
    if not all_ids or not areas:
        raise RuntimeError("product has no variants or print areas")
    placeholders = []
    for ph in areas[0].get("placeholders") or []:
        imgs = ph.get("images") or [{}]
        placeholders.append({
            "position": ph.get("position"),
            "images": [{
                "id": new_image_id,
                "x": img.get("x", 0.5), "y": img.get("y", 0.5),
                "scale": img.get("scale", 1), "angle": img.get("angle", 0),
            } for img in imgs],
        })
    if not placeholders:
        raise RuntimeError("product has no placeholders")
    return [{"variant_ids": all_ids, "placeholders": placeholders}]


def image_ids_on(product: dict, variant_id: int) -> set:
    """Every image id the print areas covering variant_id point at."""
    ids = set()
    for area in product.get("print_areas") or []:
        if int(variant_id) not in [int(v) for v in area.get("variant_ids") or []]:
            continue
        for ph in area.get("placeholders") or []:
            for img in ph.get("images") or []:
                ids.add(str(img.get("id")))
    return ids


def _upload_and_swap(product_id: str, variant_id: int, staged_name: str) -> str:
    """Upload the composed file by URL, PUT it onto the product, and confirm
    the product now prints it. Returns the new image id."""
    from api import printify_routes as pr
    base = pr._public_base_url()
    up = _pfy("POST", "/uploads/images.json", timeout=180,
              json={"file_name": f"heliogram_{product_id}.png",
                    "url": f"{base}/asset/print_uploads/{staged_name}"})
    if up.status_code not in (200, 201):
        raise RuntimeError(f"upload {up.status_code}: {up.text[:150]}")
    new_id = str((up.json() or {}).get("id") or "")
    if not new_id:
        raise RuntimeError("upload returned no image id")
    product = _get_product(product_id)
    put = _pfy("PUT", f"/shops/{_shop()}/products/{product_id}.json",
               json={"print_areas": swapped_print_areas(product, new_id)})
    if put.status_code not in (200, 201):
        raise RuntimeError(f"product PUT {put.status_code}: {put.text[:150]}")
    # Guardrail: production only ever follows a confirmed swap.
    if image_ids_on(_get_product(product_id), variant_id) != {new_id}:
        raise RuntimeError("product image after PUT does not match the fresh upload")
    return new_id


# ── the job (Phase 3) ────────────────────────────────────────────────
_running: set = set()
_tasks: set = set()
_keepalive: dict = {"task": None, "deadman_at": 0.0}


def schedule(shopify_order_id: str, order_name: str = "") -> None:
    """Start process_order in the app's event loop, keeping a reference so
    the task is not garbage collected mid-run, and keep the machine awake
    while it runs."""
    t = asyncio.get_running_loop().create_task(process_order(shopify_order_id, order_name))
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)
    k = _keepalive["task"]
    if k is None or k.done():
        _keepalive["task"] = asyncio.get_running_loop().create_task(_keep_awake())


def _ping_self() -> None:
    from api import printify_routes as pr
    try:
        requests.get(f"{pr._public_base_url()}/api/health", timeout=10)
    except Exception as e:
        _log(f"keep-awake ping failed ({type(e).__name__})")


async def _keep_awake() -> None:
    """Fly stops an idle machine (auto_stop, min_machines_running = 0) even
    while an in-process job renders or waits for Printify. A request through
    the public URL every minute counts as traffic, so the machine stays up
    until the last job ends. The dead-man scan rides along."""
    while _tasks:
        await asyncio.to_thread(_ping_self)
        if time.time() - _keepalive["deadman_at"] > _DEADMAN_EVERY_S:
            _keepalive["deadman_at"] = time.time()
            await asyncio.to_thread(deadman_check)
        await asyncio.sleep(_KEEPALIVE_S)


def resume_unfinished() -> list:
    """Start every order that is neither finished nor failed (a restart or a
    machine stop killed its job). Failed orders wait for an explicit retry,
    so a human looks at each failure once."""
    resumed = []
    for rec in list_records():
        if rec.get("status") not in _FINAL:
            schedule(rec["shopify_order_id"], rec.get("order_name", ""))
            resumed.append(rec["shopify_order_id"])
    return resumed


class _OrderLock:
    """Exclusive per-order file lock, so two processes can never run the
    same order (the in-process _running set covers one process only)."""

    def __init__(self, shopify_order_id: str):
        self.path = _record_path(shopify_order_id).with_suffix(".lock")
        self.fh = None

    def acquire(self) -> bool:
        if fcntl is None:
            return True
        self.fh = open(self.path, "a+")
        try:
            fcntl.flock(self.fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except OSError:
            self.fh.close()
            self.fh = None
            return False

    def release(self) -> None:
        if self.fh is not None:
            try:
                fcntl.flock(self.fh, fcntl.LOCK_UN)
            finally:
                self.fh.close()
                self.fh = None


async def _render(recipe: dict) -> str:
    """Time-integrated HQ render plus server compose. Returns the staged
    file name under OUTPUT_DIR/print_uploads."""
    from api import main as m
    from api import print_compose
    dt = datetime.fromisoformat(f"{recipe['date']}T{recipe['time']}:00")
    async with m._HeavyRenderSlot():
        png_url = await asyncio.to_thread(m.do_generate_sync, dt, int(recipe["wavelength"]),
                                          "SDO", "AIA", True, recipe["look"])
    png_name = os.path.basename(png_url)
    webp = os.path.join(m.OUTPUT_DIR, re.sub(r"\.png$", "_hq4096.webp", png_name))
    png = os.path.join(m.OUTPUT_DIR, png_name)
    src = next((p for p in (webp, png) if os.path.exists(p) and os.path.getsize(p) > 1000), None)
    if not src:
        raise RuntimeError("HQ render produced no file")
    out_dir = os.path.join(m.OUTPUT_DIR, "print_uploads")
    os.makedirs(out_dir, exist_ok=True)
    name = f"regen_{uuid.uuid4().hex}.png"
    await asyncio.to_thread(print_compose.compose, src, recipe["params"], os.path.join(out_dir, name))
    return name


async def process_order(shopify_order_id: str, order_name: str = "") -> Optional[dict]:
    if shopify_order_id in _running:
        return None
    lock = _OrderLock(shopify_order_id)
    if not lock.acquire():
        _log(f"order {shopify_order_id} is already running in another process")
        return None
    _running.add(shopify_order_id)
    try:
        return await _process(shopify_order_id, order_name)
    except Exception as e:  # never let a job die silently
        rec = load_record(shopify_order_id) or {"shopify_order_id": shopify_order_id,
                                                "created_at": time.time()}
        return _fail(rec, f"unexpected error: {e}")
    finally:
        _running.discard(shopify_order_id)
        lock.release()


async def _process(shopify_order_id: str, order_name: str) -> dict:
    rec = load_record(shopify_order_id) or {
        "shopify_order_id": shopify_order_id, "order_name": order_name,
        "created_at": time.time(), "items": {},
    }
    if rec.get("status") in ("sent", "not_decoupled"):
        return rec
    rec.setdefault("items", {})
    was_sending = rec.get("status") == "sending"
    rec.update(status="finding_printify_order", error=None)
    _save_record(rec)

    order = None
    for attempt in range(_FIND_ORDER_ATTEMPTS):
        order = await asyncio.to_thread(_find_printify_order, shopify_order_id, order_name)
        if order:
            break
        await asyncio.sleep(_FIND_ORDER_SLEEP_S)
    if not order:
        return _fail(rec, "no Printify order found for this Shopify order after ~30 min")
    rec["printify_order_id"] = order.get("id")

    items = order.get("line_items") or []
    status = str(order.get("status") or "").lower()
    if was_sending and status != "on-hold":
        # The send went through but its answer was lost (crash, timeout).
        rec["status"] = "sent"
        rec["sent_at"] = time.time()
        rec["note"] = f"send confirmed from Printify status '{status}' on resume"
        _save_record(rec)
        _alert(f"Shopify order {order_name or shopify_order_id}: the send to production was "
               f"confirmed on resume (Printify status '{status}'). No action needed.")
        return rec

    intents = {str(li.get("product_id")): load_intent(str(li.get("product_id"))) for li in items}
    for pid, intent in intents.items():
        if intent is None:
            tags = await asyncio.to_thread(lambda: _get_product(pid).get("tags") or [])
            if _HQ_PENDING_TAG in [str(t) for t in tags]:
                return _fail(rec, f"product {pid} was a fast-checkout product but its print "
                                  f"recipe is missing; rebuild the print by hand")
    if not any(intents.values()):
        rec["status"] = "not_decoupled"
        _save_record(rec)
        if status == "on-hold":
            _alert(f"Shopify order {order_name or shopify_order_id} is on hold in Printify and "
                   f"was not a fast-checkout order, so no regeneration is needed. Approve it "
                   f"in Printify.")
        return rec
    if not all(intents.values()):
        return _fail(rec, "order mixes fast-checkout and normal items; handle by hand")

    if status != "on-hold":
        return _fail(rec, f"Printify order status is '{status}', not on-hold. Is manual "
                          f"order approval still ON? Check this order before it prints.")

    async def still_on_hold(step: str) -> Optional[dict]:
        now = await asyncio.to_thread(_order_status, rec["printify_order_id"])
        if now != "on-hold":
            return _fail(rec, f"Printify order left on-hold ('{now}') before {step}. "
                              f"Check this order before it prints.")
        return None

    for li in items:
        pid = str(li.get("product_id"))
        if (rec["items"].get(pid) or {}).get("image_id"):
            continue  # done on an earlier attempt
        rec["status"] = f"rendering {pid}"
        _save_record(rec)
        staged = await _render(intents[pid])
        rec["status"] = f"swapping {pid}"
        _save_record(rec)
        try:
            stop = await still_on_hold(f"swapping {pid}")
            if stop:
                return stop
            new_id = await asyncio.to_thread(_upload_and_swap, pid, int(li.get("variant_id")), staged)
        finally:
            try:
                from api import main as m
                os.remove(os.path.join(m.OUTPUT_DIR, "print_uploads", staged))
            except OSError:
                pass
        rec["items"][pid] = {"image_id": new_id, "at": time.time()}
        _save_record(rec)

    # Re-check every product right before production (guardrail).
    for li in items:
        pid = str(li.get("product_id"))
        want = rec["items"][pid]["image_id"]
        got = await asyncio.to_thread(lambda: image_ids_on(_get_product(pid), int(li.get("variant_id"))))
        if got != {want}:
            return _fail(rec, f"product {pid} image changed before production")

    stop = await still_on_hold("send_to_production")
    if stop:
        return stop
    rec["status"] = "sending"
    _save_record(rec)
    r = await asyncio.to_thread(
        _pfy, "POST", f"/shops/{_shop()}/orders/{rec['printify_order_id']}/send_to_production.json")
    if r.status_code not in (200, 201):
        return _fail(rec, f"send_to_production {r.status_code}: {r.text[:150]}")
    rec["status"] = "sent"
    rec["sent_at"] = time.time()
    _save_record(rec)
    _log(f"order {shopify_order_id}: regenerated {len(items)} item(s), sent to production")
    return rec
