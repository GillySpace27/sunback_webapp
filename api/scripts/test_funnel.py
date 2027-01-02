#!/usr/bin/env python3
"""Sales funnel counts and alert email (api/funnel_routes.py), with no network.

Run: python3 api/scripts/test_funnel.py

Covers counting and the daily cap, the step whitelist and origin gate on
POST /api/funnel/step, the operator IP exclusion, the once-per-order paid
count from the Shopify webhook, the drop-off warnings, the digest text and
its once-a-day guard, the hourly checkout-failure email, and that a failed
email never logs the key or the address. Resend is never called: requests.post
is replaced with a fake.
"""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ["FEEDBACK_DATA_DIR"] = tempfile.mkdtemp()
os.environ["ALLOWED_ORIGINS"] = "https://myheliogram.com"

from api import funnel_routes as f  # noqa: E402

KEY = "re_test_key_do_not_log"
ADDR = "owner@example.com"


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


class _Post:
    """Stands in for requests.post; records calls, answers `status` or raises."""

    def __init__(self, status=200, exc=None):
        self.status, self.exc, self.calls = status, exc, []

    def __call__(self, url, **kw):
        self.calls.append((url, kw))
        if self.exc:
            raise self.exc
        return type("R", (), {"status_code": self.status})()


def _reset():
    for p in (f._counts_file(), f._state_file()):
        if p.exists():
            p.unlink()


def _req(body: dict, origin="https://myheliogram.com", ip="203.0.113.9"):
    from starlette.requests import Request
    raw = json.dumps(body).encode()
    hdrs = [(b"origin", origin.encode()), (b"cf-connecting-ip", ip.encode())]
    sent = {"done": False}

    async def receive():
        if sent["done"]:
            return {"type": "http.disconnect"}
        sent["done"] = True
        return {"type": "http.request", "body": raw, "more_body": False}

    return Request({"type": "http", "method": "POST", "path": "/", "headers": hdrs,
                    "query_string": b""}, receive)


def _status(coro):
    from fastapi import HTTPException
    try:
        return 200, asyncio.run(coro)
    except HTTPException as e:
        return e.status_code, None


def _capture_log():
    lines = []
    real = f._log
    f._log = lines.append
    return lines, real


def test_increment_counts_and_cap():
    _reset()
    assert f.increment("store_view", "2026-12-01") == 1
    assert f.increment("store_view", "2026-12-01") == 2
    f.increment("buy_pressed", "2026-12-02")
    got = f.counts(14)
    assert got["2026-12-01"]["store_view"] == 2 and got["2026-12-01"]["buy_pressed"] == 0, got
    assert got["2026-12-02"]["buy_pressed"] == 1
    real = f._DAILY_STEP_CAP
    f._DAILY_STEP_CAP = 2
    try:
        assert f.increment("store_view", "2026-12-01") == 2  # capped
    finally:
        f._DAILY_STEP_CAP = real
    try:
        f.increment("made_up_step")
        raise AssertionError("unknown step counted")
    except ValueError:
        pass


def test_step_route_whitelist_origin_and_exclusion():
    _reset()
    assert _status(f.record_step({"step": "store_view"}, _req({})))[0] == 200
    assert _status(f.record_step({"step": "order_paid"}, _req({})))[0] == 400  # server only
    assert _status(f.record_step({"step": "nope"}, _req({})))[0] == 400
    assert _status(f.record_step({"step": "store_view"},
                                 _req({}, origin="https://evil.example")))[0] == 403
    with _Env(STATS_EXCLUDE_IPS="198.51.100.7"):
        code, out = _status(f.record_step({"step": "store_view"}, _req({}, ip="198.51.100.7")))
        assert code == 200 and out.get("excluded"), out
    assert f.counts(1)[f._today()]["store_view"] == 1


def test_paid_order_counted_once():
    _reset()
    assert f.record_paid_order("4242") is True
    assert f.record_paid_order("4242") is False  # Shopify retried the delivery
    assert f.record_paid_order("4343") is True
    assert f.counts(1)[f._today()]["order_paid"] == 2


def test_webhook_counts_paid_even_with_fast_checkout_off():
    from api import shopify_webhook_routes as w
    _reset()
    body = b'{"id": 5150, "name": "#1050", "financial_status": "paid"}'
    sig = base64.b64encode(hmac.new(b"whsec", body, hashlib.sha256).digest()).decode()
    from starlette.requests import Request
    sent = {"done": False}

    async def receive():
        if sent["done"]:
            return {"type": "http.disconnect"}
        sent["done"] = True
        return {"type": "http.request", "body": body, "more_body": False}

    hdrs = [(b"x-shopify-hmac-sha256", sig.encode()), (b"x-shopify-topic", b"orders/paid")]
    req = Request({"type": "http", "method": "POST", "path": "/", "headers": hdrs,
                   "query_string": b""}, receive)
    with _Env(SHOPIFY_WEBHOOK_SECRET="whsec", CHECKOUT_DECOUPLE=None):
        out = asyncio.run(w.order_paid(req))
    assert out["action"] == "ignored", out
    assert f.counts(1)[f._today()]["order_paid"] == 1


def test_warnings():
    row = {s: 0 for s in f.ALL_STEPS}
    row.update(home_view=40, store_view=20, product_chosen=6, buy_pressed=0)
    w = f.warnings_for(row, order_webhook_on=False)
    assert w == ["6 reached product_chosen but none reached buy_pressed."], w
    row.update(buy_pressed=3, checkout_ready=3, checkout_opened=6, checkout_failed=1)
    w = f.warnings_for(row, order_webhook_on=True)
    assert "6 reached checkout_opened but none reached order_paid." in w, w
    assert "1 checkout(s) failed in the browser." in w, w
    # A quiet day with few visits warns about nothing.
    quiet = {s: 0 for s in f.ALL_STEPS}
    quiet.update(store_view=2)
    assert f.warnings_for(quiet, order_webhook_on=True) == []


def test_digest_text_and_once_a_day():
    _reset()
    for _ in range(7):
        f.increment("store_view", "2026-12-10")
    f.increment("store_view", "2026-12-01")  # outside the 7-day window
    for _ in range(5):
        f.increment("product_chosen", "2026-12-10")
    subject, text = f.digest_text("2026-12-10", f.counts(30))
    assert subject.startswith("My Heliogram 2026-12-10: 7 store visits, 0 paid"), subject
    assert "(needs a look)" in subject and "none reached buy_pressed" in text, text
    week_line = [ln for ln in text.splitlines() if ln.startswith("store_view")][0]
    assert week_line.split()[-1] == "7", week_line
    post = _Post()
    real = f.requests.post
    f.requests.post = post
    try:
        with _Env(RESEND_API_KEY=KEY, ALERT_EMAIL=ADDR):
            assert f.send_digest("2026-12-10")["sent"] is True
            assert f.send_digest("2026-12-10")["reason"] == "already sent"
            assert f.send_digest("2026-12-10", force=True)["sent"] is True
    finally:
        f.requests.post = real
    assert len(post.calls) == 2
    sent = post.calls[0][1]["json"]
    assert sent["to"] == [ADDR] and "text" in sent and "html" not in sent


def test_checkout_failure_emails_at_most_hourly():
    _reset()
    post = _Post()
    real = f.requests.post
    f.requests.post = post
    try:
        with _Env(RESEND_API_KEY=KEY, ALERT_EMAIL=ADDR):
            for _ in range(3):
                code, _out = _status(f.record_step({"step": "checkout_failed"}, _req({})))
                assert code == 200
    finally:
        f.requests.post = real
    assert len(post.calls) == 1, post.calls
    assert f.counts(1)[f._today()]["checkout_failed"] == 3
    assert f._claim("x", 3600, now=100000.0) and not f._claim("x", 3600, now=101000.0)
    assert f._claim("x", 3600, now=104000.0)


def test_email_skipped_without_settings_and_never_logs_secrets():
    lines, real_log = _capture_log()
    post = _Post(exc=RuntimeError(f"connect failed for {KEY} {ADDR}"))
    real = f.requests.post
    f.requests.post = post
    try:
        with _Env(RESEND_API_KEY=None, ALERT_EMAIL=None, FEEDBACK_NOTIFY_EMAIL=None):
            assert f.send_alert_email("s", "t") is False
        assert not post.calls
        with _Env(RESEND_API_KEY=KEY, ALERT_EMAIL=ADDR):
            assert f.send_alert_email("s", "t") is False
        with _Env(RESEND_API_KEY=KEY, ALERT_EMAIL=None, FEEDBACK_NOTIFY_EMAIL=ADDR):
            post.exc = None
            assert f.send_alert_email("s", "t") is True  # falls back to the feedback inbox
    finally:
        f.requests.post = real
        f._log = real_log
    joined = "\n".join(lines)
    assert KEY not in joined and ADDR not in joined, joined
    assert "RuntimeError" in joined, joined


def main():
    tests = [(n, fn) for n, fn in sorted(globals().items()) if n.startswith("test_") and callable(fn)]
    failed = 0
    for name, fn in tests:
        try:
            fn()
            print("PASS", name)
        except Exception as ex:  # noqa: BLE001 - report every failure, then exit 1
            failed += 1
            print("FAIL", name, "-", type(ex).__name__, ex)
    if failed:
        print(f"test_funnel: {failed} of {len(tests)} FAILED")
        return 1
    print(f"test_funnel: {len(tests)} passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
