#!/usr/bin/env python3
"""Checkout decouple: the parts that run with no network (api/order_regen.py,
api/shopify_webhook_routes.py, the checkout and store-config hooks).

Run: python3 api/scripts/test_order_regen.py

Covers the webhook signature, recipe validation, the print-area swap that
lists every variant (Printify code 8251), the post-swap image check, intent
and record storage, the dead-man alert, and the flag gating of the webhook,
store-config and checkout. Printify itself is never called: the one job test
replaces the Printify and render helpers with fakes.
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


def _run_job(order_status="on-hold", fail_guard=False):
    """Run process_order against fakes. Returns (record, calls, alerts)."""
    calls, alerts = [], []
    state = {"image": "old"}

    def fake_pfy(method, path, **kw):
        calls.append((method, path))
        if path.startswith("/shops/S/orders.json"):
            return _Resp(200, {"data": [{"id": "ord1", "status": order_status,
                                         "metadata": {"shop_order_id": 777, "shop_order_label": "#1001"},
                                         "line_items": [{"product_id": PID, "variant_id": 101}]}]})
        if path == "/uploads/images.json":
            return _Resp(200, {"id": "img_new"})
        if method == "GET" and path.endswith(f"/products/{PID}.json"):
            img = "tampered" if (fail_guard and state["image"] == "img_new") else state["image"]
            return _Resp(200, {"variants": PRODUCT["variants"], "print_areas": [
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
    try:
        order_regen.save_intent(PID, RECIPE)
        rec = asyncio.run(order_regen.process_order(str(int(time.time() * 1000) % 10**9), "#1001"))
    finally:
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
    body = b'{"id": 4242, "name": "#1042"}'
    with _Env(SHOPIFY_WEBHOOK_SECRET=None, CHECKOUT_DECOUPLE="1"):
        assert _status(w.order_paid(_req(body)))[0] == 503
        cfg = json.loads(asyncio.run(pr.store_config()).body)
        assert cfg["checkout_decouple"] is False, cfg
    with _Env(SHOPIFY_WEBHOOK_SECRET="whsec", CHECKOUT_DECOUPLE=None):
        assert _status(w.order_paid(_req(body, {"X-Shopify-Hmac-Sha256": "bad"})))[0] == 401
        code, out = _status(w.order_paid(_req(body, {"X-Shopify-Hmac-Sha256": _sign(body, "whsec")})))
        assert code == 200 and out["action"] == "ignored", out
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
