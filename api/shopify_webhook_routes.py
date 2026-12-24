"""Shopify orders/paid webhook and operator endpoints for the checkout
decouple (api/order_regen.py, api/scripts/checkout_decouple_plan.md Phase 3).

POST /api/shopify/order-paid   Shopify webhook, HMAC-verified, answers fast
GET  /api/shopify/admin/regen_status          X-Admin-Key
POST /api/shopify/admin/retry_regen?order_id= X-Admin-Key
POST /api/shopify/admin/sweep_regen           X-Admin-Key, resumes stuck orders

Off by default: with CHECKOUT_DECOUPLE unset and no saved fast-checkout
recipes the webhook acknowledges and does nothing, and with
SHOPIFY_WEBHOOK_SECRET unset it answers 503, so a registered webhook cannot
start a regeneration on an unprepared server. Only the orders/paid topic for
an order Shopify reports as paid is acted on.

On startup, orders whose job was cut short (restart, machine stop) resume.
"""
from __future__ import annotations

import hmac
import json

from fastapi import APIRouter, HTTPException, Request

from api import funnel_routes, order_regen, settings

router = APIRouter(prefix="/shopify", tags=["Shopify webhooks"])


def _reject(status: int, endpoint: str, why: str, detail: str) -> HTTPException:
    """Log the endpoint and a safe reason (never a key or a signature), then
    hand back the exception to raise."""
    order_regen._log(f"{endpoint} rejected {status}: {why}")
    return HTTPException(status_code=status, detail=detail)


def _check_admin(request: Request, endpoint: str) -> None:
    expected = (settings.env("FEEDBACK_ADMIN_KEY") or "").strip()
    if not expected:
        raise _reject(503, endpoint, "admin key not configured",
                      "Admin access disabled: set FEEDBACK_ADMIN_KEY.")
    got = (request.headers.get("X-Admin-Key") or "").strip()
    if not got or not hmac.compare_digest(got, expected):
        raise _reject(401, endpoint, "bad or missing admin key", "Bad admin key.")


@router.on_event("startup")
async def _resume_on_startup() -> None:
    if not order_regen.webhook_secret():
        return
    try:
        resumed = order_regen.resume_unfinished()
        if resumed:
            order_regen._log(f"resumed {len(resumed)} unfinished order(s) on startup")
    except Exception as e:  # startup must never fail on this
        order_regen._log(f"startup resume failed ({type(e).__name__})")


def _count_paid(raw: bytes) -> None:
    """Count a paid order in the sales funnel (api/funnel_routes.py), whether
    or not fast checkout is on. Never raises."""
    try:
        body = json.loads(raw)
        if isinstance(body, dict) and str(body.get("financial_status") or "") == "paid":
            funnel_routes.record_paid_order(str(int(body.get("id"))))
    except (ValueError, TypeError):
        pass


@router.post("/order-paid")
async def order_paid(request: Request) -> dict:
    secret = order_regen.webhook_secret()
    if not secret:
        raise _reject(503, "order-paid", "webhook secret not set", "Webhook not configured.")
    raw = await request.body()
    if not order_regen.verify_hmac(raw, request.headers.get("X-Shopify-Hmac-Sha256", ""), secret):
        raise _reject(401, "order-paid", "signature mismatch", "Bad signature.")
    order_regen.deadman_check()
    topic = (request.headers.get("X-Shopify-Topic") or "").strip()
    if topic != "orders/paid":
        order_regen._log(f"order-paid ignored topic '{topic[:40]}'")
        return {"ok": True, "action": "ignored", "reason": "not orders/paid"}
    _count_paid(raw)
    if not order_regen.should_handle():
        return {"ok": True, "action": "ignored", "reason": "decouple off"}
    try:
        body = json.loads(raw)
        order_id = str(int(body.get("id")))
    except (ValueError, TypeError, AttributeError):
        raise _reject(400, "order-paid", "body has no numeric order id", "No order id.")
    financial = str(body.get("financial_status") or "")
    if financial != "paid":
        order_regen._log(f"order-paid ignored order {order_id}: financial_status '{financial[:20]}'")
        return {"ok": True, "action": "ignored", "reason": "not paid"}
    name = str(body.get("name") or "")[:32]
    rec = order_regen.load_record(order_id)
    if rec and rec.get("status") not in ("needs_recovery",):
        # Shopify retries deliveries; one job per order.
        return {"ok": True, "action": "duplicate", "status": rec.get("status")}
    if rec is None:
        order_regen.queue_record(order_id, name)  # persisted before we answer
        order_regen.schedule(order_id, name)
    return {"ok": True, "action": "scheduled" if rec is None else "left for retry"}


@router.get("/admin/regen_status")
async def regen_status(request: Request) -> dict:
    _check_admin(request, "regen_status")
    order_regen.deadman_check()
    return {"enabled": order_regen.enabled(), "orders": order_regen.list_records()}


@router.post("/admin/retry_regen")
async def retry_regen(request: Request, order_id: str) -> dict:
    _check_admin(request, "retry_regen")
    if not order_id.isdigit():
        raise _reject(400, "retry_regen", "order_id not numeric",
                      "order_id must be the numeric Shopify order id.")
    rec = order_regen.load_record(order_id)
    if rec and rec.get("status") == "sent":
        return {"ok": True, "action": "already sent"}
    order_regen.queue_record(order_id, (rec or {}).get("order_name", ""))
    order_regen.schedule(order_id, (rec or {}).get("order_name", ""))
    return {"ok": True, "action": "scheduled"}


@router.post("/admin/sweep_regen")
async def sweep_regen(request: Request) -> dict:
    """Resume every order that is neither finished nor failed, for example
    after a restart killed a running job. Failed orders wait for an explicit
    retry, so a human looks at each failure once."""
    _check_admin(request, "sweep_regen")
    resumed = order_regen.resume_unfinished()
    return {"ok": True, "resumed": resumed, "deadman_alerts": order_regen.deadman_check()}
