#!/usr/bin/env python3
"""Checkout decouple: the parts that run with no network (api/order_regen.py,
api/shopify_webhook_routes.py, the checkout and store-config hooks).

Run: python3 api/scripts/test_order_regen.py

Covers the webhook signature, topic and paid checks, recipe validation, the
print-area swap that lists every variant (Printify code 8251), the post-swap
image check, the on-hold re-checks, the lost-answer send, the missing-recipe
guard, intent and record storage, the dead-man alert, the alert log that
never shows the webhook URL, and the flag gating of the webhook, store-config
and checkout. Printify itself is never called: the job tests replace the
Printify and render helpers with fakes.
"""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ["FEEDBACK_DATA_DIR"] = tempfile.mkdtemp()

from api import order_regen  # noqa: E402

PID = "a" * 24
RECIPE = {"date": "2026-12-01", "time": "12:00", "wavelength": 193, "look": "rhef",
          "variant_id": 101, "params": {"productId": "poster", "brightness": 100}}


class _Env:
    def __init__(self, **kv):
        self.kv = kv

    def __enter__(self):
        self.old = {k: os.environ.get(k) for k in self.kv}
        for k, v in self.kv.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def __exit__(self, *a):
        for k, v in self.old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _sign(body: bytes, secret: str) -> str:
    return base64.b64encode(hmac.new(secret.encode(), body, hashlib.sha256).digest()).decode()


def test_hmac():
    body = b'{"id": 1}'
    assert order_regen.verify_hmac(body, _sign(body, "s3"), "s3")
    assert not order_regen.verify_hmac(body, _sign(body, "other"), "s3")
    assert not order_regen.verify_hmac(body + b" ", _sign(body, "s3"), "s3")
    assert not order_regen.verify_hmac(body, "", "s3")
    assert not order_regen.verify_hmac(body, _sign(body, ""), "")


def test_enabled_needs_flag_and_secret():
    with _Env(CHECKOUT_DECOUPLE="true", SHOPIFY_WEBHOOK_SECRET=None):
        assert not order_regen.enabled(), "flag alone must not open the fast path"
    with _Env(CHECKOUT_DECOUPLE=None, SHOPIFY_WEBHOOK_SECRET="x"):
        assert not order_regen.enabled()
    with _Env(CHECKOUT_DECOUPLE="1", SHOPIFY_WEBHOOK_SECRET="x"):
        assert order_regen.enabled()


def test_clean_recipe():
    assert order_regen.clean_recipe(RECIPE) == RECIPE
    bad = [
        dict(RECIPE, date="2026-13-40"), dict(RECIPE, date="12/01/2026"), dict(RECIPE, time="1200"),
        dict(RECIPE, wavelength=999), dict(RECIPE, look="sepia"), dict(RECIPE, variant_id="x"),
        dict(RECIPE, params={"textOverlay": {"text": "Happy birthday"}}),
        dict(RECIPE, params={"clockNumbers": True}), dict(RECIPE, params="no"),
        dict(RECIPE, params={"pad": "x" * 9000}), "not a dict", None,
    ]
    for b in bad:
        assert order_regen.clean_recipe(b) is None, b


def test_intent_round_trip():
    order_regen.save_intent(PID, RECIPE)
    got = order_regen.load_intent(PID)
    assert got["params"] == RECIPE["params"] and got["printify_product_id"] == PID
    assert order_regen.load_intent("../../etc/passwd") is None
    try:
        order_regen.save_intent("../x", RECIPE)
        raise AssertionError("path-like product id accepted")
    except ValueError:
        pass


PRODUCT = {
    "variants": [{"id": 101}, {"id": 102}, {"id": 103}],
    "print_areas": [{"variant_ids": [101], "placeholders": [
        {"position": "front", "images": [{"id": "old", "x": 0.4, "y": 0.6, "scale": 1.2,
                                          "angle": 0, "src": "https://x", "name": "n"}]}]}],
}


def test_swap_lists_every_variant_and_keeps_placement():
    areas = order_regen.swapped_print_areas(PRODUCT, "new")
    assert len(areas) == 1 and areas[0]["variant_ids"] == [101, 102, 103]
    img = areas[0]["placeholders"][0]["images"][0]
    assert img == {"id": "new", "x": 0.4, "y": 0.6, "scale": 1.2, "angle": 0}, img
    after = {"variants": PRODUCT["variants"], "print_areas": areas}
    assert order_regen.image_ids_on(after, 101) == {"new"}
    assert order_regen.image_ids_on(PRODUCT, 101) == {"old"}
    assert order_regen.image_ids_on(PRODUCT, 999) == set()


def test_deadman_alerts_once():
    sent = []
    real = order_regen._alert
    order_regen._alert = sent.append
    try:
        order_regen._save_record({"shopify_order_id": "555", "status": "rendering x",
                                  "created_at": time.time() - 7 * 3600})
        order_regen._save_record({"shopify_order_id": "556", "status": "sent",
                                  "created_at": time.time() - 7 * 3600})
        assert order_regen.deadman_check() == 1 and len(sent) == 1 and "555" in sent[0]
        assert order_regen.deadman_check() == 0, "a stuck order pages once"
    finally:
        order_regen._alert = real


class _Resp:
    def __init__(self, code, data=None):
        self.status_code = code
        self._data = data or {}
        self.text = json.dumps(self._data)

    def json(self):
        return self._data


def _run_job(order_status="on-hold", fail_guard=False, live_status=None, intent=True,
             tags=None, record=None):
    """Run process_order against fakes. Returns (record, calls, alerts).
    live_status is what a fresh GET of the order answers (defaults to
    order_status); record is a pre-existing record for the order."""
    calls, alerts = [], []
    state = {"image": "old"}
    oid = str(int(time.time() * 1000) % 10**9)

    def fake_pfy(method, path, **kw):
        calls.append((method, path))
        if path == "/shops/S/orders/ord1.json":
            return _Resp(200, {"id": "ord1", "status": live_status or order_status})
        if path.startswith("/shops/S/orders.json"):
            return _Resp(200, {"data": [{"id": "ord1", "status": order_status,
                                         "metadata": {"shop_order_id": oid, "shop_order_label": "#1001"},
                                         "line_items": [{"product_id": PID, "variant_id": 101}]}]})
        if path == "/uploads/images.json":
            return _Resp(200, {"id": "img_new"})
        if method == "GET" and path.endswith(f"/products/{PID}.json"):
            img = "tampered" if (fail_guard and state["image"] == "img_new") else state["image"]
            return _Resp(200, {"variants": PRODUCT["variants"], "tags": tags or [], "print_areas": [
                {"variant_ids": [101, 102, 103], "placeholders": [{"position": "front", "images": [{"id": img}]}]}]})
        if method == "PUT":
            state["image"] = kw["json"]["print_areas"][0]["placeholders"][0]["images"][0]["id"]
            return _Resp(200, {})
        if path.endswith("send_to_production.json"):
            return _Resp(200, {})
        return _Resp(404)

    async def fake_render(recipe):
        return "staged.png"

    saved = (order_regen._pfy, order_regen._shop, order_regen._render, order_regen._alert)
    order_regen._pfy, order_regen._shop = fake_pfy, (lambda: "S")
    order_regen._render, order_regen._alert = fake_render, alerts.append
    intent_path = order_regen._dir("order_intents") / f"{PID}.json"
    try:
        if intent:
            order_regen.save_intent(PID, RECIPE)
        elif intent_path.exists():
            intent_path.unlink()
        if record:
            order_regen._save_record(dict(record, shopify_order_id=oid, created_at=time.time()))
        rec = asyncio.run(order_regen.process_order(oid, "#1001"))
    finally:
        order_regen.save_intent(PID, RECIPE)
        order_regen._pfy, order_regen._shop, order_regen._render, order_regen._alert = saved
    return rec, calls, alerts


def test_job_sends_only_after_verified_swap():
    rec, calls, alerts = _run_job()
    assert rec["status"] == "sent", rec
    paths = [p for _, p in calls]
    assert any(p.endswith("send_to_production.json") for p in paths)
    assert paths.index("/uploads/images.json") < paths.index("/shops/S/orders/ord1/send_to_production.json")
    assert not alerts


def test_job_never_sends_when_guard_fails():
    rec, calls, alerts = _run_job(fail_guard=True)
    assert rec["status"] == "needs_recovery", rec
    assert not any(p.endswith("send_to_production.json") for _, p in calls)
    assert alerts and "nothing sent to production" in alerts[0]


def test_job_refuses_order_not_on_hold():
    rec, calls, alerts = _run_job(order_status="in-production")
    assert rec["status"] == "needs_recovery" and "manual" in rec["error"], rec
    assert not any(m == "PUT" or p.endswith("send_to_production.json") for m, p in calls)


def test_job_stops_when_order_leaves_hold_mid_run():
    rec, calls, alerts = _run_job(live_status="in-production")
    assert rec["status"] == "needs_recovery" and "left on-hold" in rec["error"], rec
    assert not any(m == "PUT" or p.endswith("send_to_production.json") for m, p in calls)


def test_fast_checkout_product_without_recipe_is_never_approved():
    rec, calls, alerts = _run_job(intent=False, tags=["hq-pending"])
    assert rec["status"] == "needs_recovery" and "recipe is missing" in rec["error"], rec
    assert not any(p.endswith("send_to_production.json") for _, p in calls)
    rec, calls, alerts = _run_job(intent=False, tags=[])
    assert rec["status"] == "not_decoupled", rec


def test_lost_send_answer_is_reconciled_not_failed():
    rec, calls, alerts = _run_job(order_status="in-production", record={"status": "sending", "items": {}})
    assert rec["status"] == "sent" and "confirmed" in rec["note"], rec
    assert not any(m == "PUT" or p.endswith("send_to_production.json") for m, p in calls)


def test_alert_failure_never_logs_the_webhook_url():
    secret_url = "https://hooks.slack.com/services/T000/B000/SECRETPART"
    logged = []
    real_log, real_post = order_regen._log, order_regen.requests.post

    def boom(url, **kw):
        raise RuntimeError(f"connection failed for {url}")

    order_regen._log, order_regen.requests.post = logged.append, boom
    try:
        with _Env(ORDER_ALERT_WEBHOOK_URL=secret_url):
            order_regen._alert("test")
    finally:
        order_regen._log, order_regen.requests.post = real_log, real_post
    assert logged and not any("SECRETPART" in m for m in logged), logged


def test_alert_email():
    sent, logged = [], []
    real_log, real_post = order_regen._log, order_regen.requests.post
    order_regen._log = logged.append
    order_regen.requests.post = lambda url, **kw: sent.append((url, kw)) or _Resp(200)
    env = dict(RESEND_API_KEY="KEYPART", ALERT_EMAIL="a@example.com, b@example.com",
               RESEND_FROM=None, ORDER_ALERT_WEBHOOK_URL=None, FEEDBACK_WEBHOOK_URL=None)
    try:
        with _Env(**env):
            order_regen._alert("order 1 needs recovery")
            assert len(sent) == 1 and sent[0][0] == "https://api.resend.com/emails", sent
            assert sent[0][1]["json"]["to"] == ["a@example.com", "b@example.com"], sent
            assert sent[0][1]["json"]["text"] == "order 1 needs recovery", sent
        for missing in ("RESEND_API_KEY", "ALERT_EMAIL"):
            with _Env(**{**env, missing: None}):
                order_regen._alert("x")
        assert len(sent) == 1, "nothing is sent when either setting is missing"

        def post(url, **kw):  # email down: the chat webhook must still get the alert
            if "resend" in url:
                raise RuntimeError(f"failed {kw['headers']} {kw['json']}")
            sent.append((url, kw))
            return _Resp(200)
        order_regen.requests.post = post
        with _Env(**{**env, "ORDER_ALERT_WEBHOOK_URL": "https://hooks.example/x"}):
            order_regen._alert("y")
        assert sent[-1][0] == "https://hooks.example/x", sent
    finally:
        order_regen._log, order_regen.requests.post = real_log, real_post
    assert not any("KEYPART" in m or "example.com" in m for m in logged), logged


def _req(body=b"", headers=None):
    """A starlette Request with a fixed body (no HTTP client needed)."""
    from starlette.requests import Request
    hdrs = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    sent = {"done": False}

    async def receive():
        if sent["done"]:
            return {"type": "http.disconnect"}
        sent["done"] = True
        return {"type": "http.request", "body": body, "more_body": False}

    return Request({"type": "http", "method": "POST", "path": "/", "headers": hdrs,
                    "query_string": b""}, receive)


def _status(coro):
    from fastapi import HTTPException
    try:
        return 200, asyncio.run(coro)
    except HTTPException as e:
        return e.status_code, None


def test_routes_gating():
    from api import shopify_webhook_routes as w, printify_routes as pr
    body = b'{"id": 4242, "name": "#1042", "financial_status": "paid"}'

    def signed(b, topic="orders/paid"):
        return {"X-Shopify-Hmac-Sha256": _sign(b, "whsec"), "X-Shopify-Topic": topic}

    scheduled = []
    real_schedule = order_regen.schedule
    order_regen.schedule = lambda oid, name="": scheduled.append(oid)
    intents = order_regen._dir("order_intents")
    try:
        with _Env(SHOPIFY_WEBHOOK_SECRET=None, CHECKOUT_DECOUPLE="1"):
            assert _status(w.order_paid(_req(body)))[0] == 503
            cfg = json.loads(asyncio.run(pr.store_config()).body)
            assert cfg["checkout_decouple"] is False, cfg
        with _Env(SHOPIFY_WEBHOOK_SECRET="whsec", CHECKOUT_DECOUPLE=None):
            assert _status(w.order_paid(_req(body, {"X-Shopify-Hmac-Sha256": "bad"})))[0] == 401
            for f in intents.glob("*.json"):
                f.unlink()
            code, out = _status(w.order_paid(_req(body, signed(body))))
            assert code == 200 and out["reason"] == "decouple off", out
            # Flag switched off after fast-checkout products exist: still handled.
            order_regen.save_intent(PID, RECIPE)
            code, out = _status(w.order_paid(_req(body, signed(body))))
            assert code == 200 and out["action"] == "scheduled", out
            assert scheduled == ["4242"] and order_regen.load_record("4242")["status"] == "queued"
        with _Env(SHOPIFY_WEBHOOK_SECRET="whsec", CHECKOUT_DECOUPLE="1"):
            code, out = _status(w.order_paid(_req(body, signed(body, "orders/cancelled"))))
            assert out["reason"] == "not orders/paid", out
            unpaid = b'{"id": 4343, "financial_status": "pending"}'
            code, out = _status(w.order_paid(_req(unpaid, signed(unpaid))))
            assert out["reason"] == "not paid", out
            assert scheduled == ["4242"], scheduled
    finally:
        order_regen.schedule = real_schedule
    with _Env(FEEDBACK_ADMIN_KEY="k"):
        assert _status(w.regen_status(_req()))[0] == 401
        assert _status(w.regen_status(_req(headers={"X-Admin-Key": "k"})))[0] == 200


def main():
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print("PASS", name)
        except Exception as ex:  # noqa: BLE001 - report every failure, then exit 1
            failed += 1
            print("FAIL", name, "-", type(ex).__name__, ex)
    if failed:
        print(f"test_order_regen: {failed} of {len(tests)} FAILED")
        return 1
    print(f"test_order_regen: {len(tests)} passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
