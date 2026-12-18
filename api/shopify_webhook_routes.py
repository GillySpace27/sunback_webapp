"""Shopify orders/paid webhook and operator endpoints for the checkout
decouple (api/order_regen.py, api/scripts/checkout_decouple_plan.md Phase 3).

POST /api/shopify/order-paid   Shopify webhook, HMAC-verified, answers fast
GET  /api/shopify/admin/regen_status          X-Admin-Key
POST /api/shopify/admin/retry_regen?order_id= X-Admin-Key
POST /api/shopify/admin/sweep_regen           X-Admin-Key, resumes stuck orders

Off by default: with CHECKOUT_DECOUPLE unset the webhook acknowledges and
does nothing, and with SHOPIFY_WEBHOOK_SECRET unset it answers 503, so a
registered webhook cannot start a regeneration on an unprepared server.
"""
from __future__ import annotations

import hmac
import json

from fastapi import APIRouter, HTTPException, Request

from api import order_regen, settings

router = APIRouter(prefix="/shopify", tags=["Shopify webhooks"])


def _check_admin(request: Request) -> None:
    expected = (settings.env("FEEDBACK_ADMIN_KEY") or "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="Admin access disabled: set FEEDBACK_ADMIN_KEY.")
    got = (request.headers.get("X-Admin-Key") or "").strip()
    if not got or not hmac.compare_digest(got, expected):
        raise HTTPException(status_code=401, detail="Bad admin key.")


@router.post("/order-paid")
async def order_paid(request: Request):
    secret = order_regen.webhook_secret()
    if not secret:
        raise HTTPException(status_code=503, detail="Webhook not configured.")
    raw = await request.body()
    if not order_regen.verify_hmac(raw, request.headers.get("X-Shopify-Hmac-Sha256", ""), secret):
        raise HTTPException(status_code=401, detail="Bad signature.")
    order_regen.deadman_check()
    if not order_regen.enabled():
        return {"ok": True, "action": "ignored", "reason": "decouple off"}
    try:
        body = json.loads(raw)
        order_id = str(int(body.get("id")))
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(status_code=400, detail="No order id.")
    name = str(body.get("name") or "")[:32]
    rec = order_regen.load_record(order_id)
    if rec and rec.get("status") not in ("needs_recovery",):
        # Shopify retries deliveries; one job per order.
        return {"ok": True, "action": "duplicate", "status": rec.get("status")}
    if rec is None:
        order_regen.schedule(order_id, name)
    return {"ok": True, "action": "scheduled" if rec is None else "left for retry"}


@router.get("/admin/regen_status")
async def regen_status(request: Request):
    _check_admin(request)
    order_regen.deadman_check()
    return {"enabled": order_regen.enabled(), "orders": order_regen.list_records()}


@router.post("/admin/retry_regen")
async def retry_regen(request: Request, order_id: str):
    _check_admin(request)
    if not order_id.isdigit():
        raise HTTPException(status_code=400, detail="order_id must be the numeric Shopify order id.")
    rec = order_regen.load_record(order_id)
    if rec and rec.get("status") == "sent":
        return {"ok": True, "action": "already sent"}
    order_regen.schedule(order_id, (rec or {}).get("order_name", ""))
    return {"ok": True, "action": "scheduled"}


@router.post("/admin/sweep_regen")
async def sweep_regen(request: Request):
    """Resume every order that is neither finished nor failed, for example
    after a restart killed a running job. Failed orders wait for an explicit
    retry, so a human looks at each failure once."""
    _check_admin(request)
    resumed = []
    for rec in order_regen.list_records():
        if rec.get("status") not in ("sent", "not_decoupled", "needs_recovery"):
            order_regen.schedule(rec["shopify_order_id"], rec.get("order_name", ""))
            resumed.append(rec["shopify_order_id"])
    return {"ok": True, "resumed": resumed, "deadman_alerts": order_regen.deadman_check()}
