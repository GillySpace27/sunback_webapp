"""cart_permalink attribution and line item properties (front-door scope,
2026-11-29). Run: python3 api/scripts/test_cart_attribution.py"""
import base64
import json
import os
import sys
from datetime import datetime
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
from api.shopify_storefront import _product_type_from_title, cart_permalink

OFF_SALE = datetime(2026, 12, 6, 12, 0, tzinfo=ZoneInfo("America/Denver"))
ON_SALE = datetime(2026, 12, 1, 12, 0, tzinfo=ZoneInfo("America/Denver"))


def q(url):
    return parse_qs(urlsplit(url).query)


# No extras: the link is unchanged.
assert "?" not in cart_permalink("123", 1, now=OFF_SALE)

# Attribution: ref prefers utm_source, values are slugged and capped.
url = cart_permalink("123", 1, now=ON_SALE, attribution={
    "door": "film", "utm_source": "Bluesky Post", "utm_medium": "social",
    "utm_campaign": "x" * 200, "evil": "nope",
})
p = q(url)
assert p["discount"] == ["CYBERSUN20"], url
assert p["ref"] == ["bluesky-post"], url
assert p["attributes[door]"] == ["film"], url
assert p["attributes[utm_medium]"] == ["social"], url
assert len(p["attributes[utm_campaign]"][0]) == 64, url
assert "attributes[evil]" not in p, url
assert all(k in ("discount", "ref") or k.startswith("attributes[") for k in p), url

# Hostile values cannot inject extra parameters.
p = q(cart_permalink("123", 1, now=OFF_SALE, attribution={"door": "a&discount=FREE"}))
assert "discount" not in p and p["ref"] == ["adiscountfree"], p

# Bad input types never raise.
assert cart_permalink("123", 1, now=OFF_SALE, attribution={"door": 5}).endswith("/cart/123:1")
assert cart_permalink("123", 1, now=OFF_SALE, attribution="junk").endswith("/cart/123:1")

# Properties stay off unless the flag is set.
props = {"Look": "Enhanced", "Moment (UTC)": "14:30"}
os.environ.pop("SHOPIFY_PERMALINK_PROPERTIES", None)
assert "properties" not in q(cart_permalink("123", 1, now=OFF_SALE, properties=props))
os.environ["SHOPIFY_PERMALINK_PROPERTIES"] = "1"
blob = q(cart_permalink("123", 1, now=OFF_SALE, properties=props))["properties"][0]
assert json.loads(base64.urlsafe_b64decode(blob + "=" * (-len(blob) % 4))) == props, blob
os.environ.pop("SHOPIFY_PERMALINK_PROPERTIES")

# Product type from the title.
assert _product_type_from_title("Solar 193Å · 2024-06-21 · Matte Poster") == "Matte Poster"
assert _product_type_from_title(
    "Solar 171Å \u2014 2026-11-19 · Ceramic Mug \u2014 15oz (Black)") == "Ceramic Mug, 15oz (Black)"
assert _product_type_from_title("Fancy Mug") == ""
print("test_cart_attribution: ok")
