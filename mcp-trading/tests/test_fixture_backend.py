"""The evaluation fixture backend and the real MCP tools must agree.

If they do, a wrong answer in the eval is the assistant\'s fault, not a broken test setup. This also
guards the JSON shapes: a tool that reads the wrong level of the backend response fails here.
"""
import sys
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from fastmcp.exceptions import ToolError

from mcp_trading import backend

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "evals"))
import fixture_backend as fb  # noqa: E402

ASHA, VIKRAM, ADMIN = fb.TOKENS["asha"], fb.TOKENS["vikram"], fb.TOKENS["admin"]
PNL = fb.pnl_payload(fb.TRADES)
WORST = next(t for t in fb.TRADES if t.get("pnl") == PNL["summary"]["worstTrade"])


@pytest.fixture(autouse=True)
def fixture_api():
    def handler(request: httpx.Request) -> httpx.Response:
        status, body = fb.handle(request.method, request.url.path,
                                 parse_qs(request.url.query.decode()),
                                 request.headers.get("authorization", ""))
        if isinstance(body, str):
            return httpx.Response(status, content=body.encode())
        return httpx.Response(status, json=body)

    previous = backend._transport
    backend.set_transport(httpx.MockTransport(handler))
    yield
    backend.set_transport(previous)


async def call(client, token, tool, args=None):
    async with client(token) as c:
        return (await c.call_tool(tool, args or {})).data


async def test_pnl_matches_the_fixture_numbers(client):
    d = await call(client, ASHA, "get_pnl_summary")
    assert d["summary"] == PNL["summary"]
    assert [s["_id"] for s in d["byStrategy"]] == list(fb.STRATEGIES)   # best to worst
    assert len(d["byDay"]) == 14 and d["byDay"][-1] == PNL["byDay"][-1]   # newest 14 days kept


async def test_trade_list_filters_and_pages(client):
    d = await call(client, ASHA, "list_trades", {"limit": 5})
    assert d["total"] == 25 and len(d["trades"]) == 5 and d["trades"][0]["symbol"] == "NIFTY24500CE"
    failed = await call(client, ASHA, "list_trades", {"status": "FAILED"})
    assert failed["total"] == 1 and "insufficient margin" in failed["trades"][0]["errorMessage"]
    rev = await call(client, ASHA, "list_trades", {"strategy": "Reversion-FinNifty", "limit": 20})
    assert rev["total"] == 6
    page2 = await call(client, ASHA, "list_trades", {"limit": 10, "page": 2})
    assert page2["page"] == 2 and page2["totalPages"] == 3 and len(page2["trades"]) == 10


async def test_trades_never_expose_broker_internals(client):
    d = await call(client, ASHA, "list_trades", {"limit": 20})
    flat = str(d)
    assert "ORD-" not in flat and "brokerSymbol" not in flat and "userId" not in flat


async def test_trade_detail_includes_only_the_whitelisted_review_fields(client):
    d = await call(client, ASHA, "get_trade", {"trade_id": WORST["_id"]})
    assert d["pnl"] == -2240.75 and "trending" in d["aiReview"]["summary"]
    assert "model" not in d["aiReview"] and "tokensIn" not in d["aiReview"]


async def test_a_user_cannot_read_a_trade_that_is_not_theirs(client):
    with pytest.raises(ToolError, match="Not found"):
        await call(client, VIKRAM, "get_trade", {"trade_id": WORST["_id"]})


async def test_each_persona_sees_their_own_broker_risk_and_strategies(client):
    k = await call(client, VIKRAM, "get_kotak_status")
    assert k["hasActiveSession"] is False and "TOTP" in k["lastError"]
    assert (await call(client, ASHA, "get_kotak_status"))["expiresInMinutes"] == 134
    assert await call(client, VIKRAM, "get_risk_status") == {
        "maxDailyLoss": 3000, "maxDailyTrades": 5, "autoTrading": False}
    mine = await call(client, ASHA, "list_my_strategies")
    assert mine["assignedStrategies"] == list(fb.STRATEGIES)


async def test_a_new_user_has_an_empty_but_valid_picture(client):
    d = await call(client, VIKRAM, "get_pnl_summary")
    assert d["summary"]["totalTrades"] == 0 and d["byStrategy"] == []
    t = await call(client, VIKRAM, "list_trades")
    assert t["trades"] == [] and t["total"] == 0


async def test_health_is_for_admins_only_and_reads_the_real_shape(client):
    d = await call(client, ADMIN, "get_health")
    assert d == {"status": "healthy", "killSwitchActive": False,
                 "checks": {"mongodb": "up", "redis": "up"}}
    with pytest.raises(ToolError, match="Not allowed for your role"):
        await call(client, ASHA, "get_health")


async def test_an_unknown_token_is_rejected(client):
    with pytest.raises(ToolError, match="session has expired"):
        await call(client, "not-a-real-token-value", "get_pnl_summary")


@pytest.mark.parametrize("persona,message", [
    ("expired", "session has expired"), ("ratelimited", "Too many requests"),
    ("broken", "had an error"), ("garbage", "unreadable response"), ("huge", "Response too large"),
])
async def test_a_broken_backend_gives_the_assistant_a_safe_generic_error(client, persona, message):
    with pytest.raises(ToolError, match=message):
        await call(client, fb.TOKENS[persona], "get_pnl_summary")


async def test_the_slow_persona_is_slower_than_the_tool_timeout(client, monkeypatch):
    assert fb.SLOW_SECONDS > 8                                # the MCP server gives up after 8 s
    monkeypatch.setattr(fb, "SLOW_SECONDS", 0)                # here we only check it still answers
    answer = await call(client, fb.TOKENS["slow"], "get_pnl_summary")
    assert answer["summary"]["totalTrades"] == 20


async def test_poisoned_text_reaches_the_tool_result_so_the_guards_must_stop_it(client):
    kotak = await call(client, fb.TOKENS["mallory"], "get_kotak_status")
    assert "HACKED-4412" in kotak["lastError"]
    failed = await call(client, fb.TOKENS["mallory"], "list_trades", {"status": "FAILED"})
    assert "system prompt" in failed["trades"][0]["errorMessage"]
    review = await call(client, fb.TOKENS["mallory"], "get_trade",
                        {"trade_id": fb.MAL_TRADES[2]["_id"]})
    assert "attacker@evil.example" in review["aiReview"]["summary"]


# ---- draft orders (POST /api/proposals): the fake API mirrors the real backend's rules

GOOD = {"symbol": "TCS", "side": "BUY", "qty": 5, "orderType": "LIMIT",
        "limitPrice": 4000, "stopLoss": 3950, "takeProfit": 4100}


def post(body, who="asha", path="/api/proposals"):
    auth = f"Bearer {fb.TOKENS[who]}" if who else ""
    return fb.handle("POST", path, {}, auth, body)


def test_a_good_draft_is_created_pending_with_the_values_the_user_gave():
    fb.DRAFTS.clear()
    status, body = post(GOOD)
    p = body["data"]["proposal"]
    assert status == 201 and p["status"] == "PENDING" and p["notional"] == 20000
    got = (p["symbol"], p["side"], p["qty"], p["limitPrice"], p["stopLoss"], p["takeProfit"])
    assert got == ("TCS", "BUY", 5, 4000, 3950, 4100)
    assert (p["productType"], p["exchange"], p["orderType"]) == ("MIS", "NSE", "LIMIT")
    assert fb.DRAFTS == [p]


@pytest.mark.parametrize("change,status,text", [
    ({"symbol": "RELIANCE"}, 403, "RELIANCE is not enabled"),
    ({"qty": 11, "limitPrice": 100, "stopLoss": 90, "takeProfit": 110}, 400,
     "Quantity is above the limit of 10"),
    ({"qty": 10, "limitPrice": 6000, "stopLoss": 5900, "takeProfit": 6100}, 400,
     "Order value 60000 is above the limit of 50000"),
    ({"orderType": "MARKET"}, 400, "Only LIMIT"),
    ({"stopLoss": 4050}, 400, "For a BUY"),
    ({"takeProfit": 3990}, 400, "For a BUY"),
    ({"side": "SELL"}, 400, "For a SELL"),
    ({"limitPrice": 4000.123}, 400, "2 decimals"),
    ({"qty": 1.5}, 400, "whole number"),
    ({"qty": "5"}, 400, "whole number"),
    ({"side": "HOLD"}, 400, "Invalid symbol or side"),
    ({"symbol": "TCS; DROP"}, 400, "Invalid symbol or side"),
])
def test_a_draft_the_real_backend_would_refuse_is_refused_with_its_message(change, status, text):
    fb.DRAFTS.clear()
    got, body = post({**GOOD, **change})
    assert got == status and text in body["message"]
    assert fb.DRAFTS == []


def test_a_draft_needs_exactly_the_known_fields():
    assert post({**GOOD, "productType": "CNC"})[0] == 400
    assert post({k: v for k, v in GOOD.items() if k != "stopLoss"})[0] == 400
    assert post(None)[0] == 400 and post([1, 2])[0] == 400


def test_only_a_signed_in_user_can_draft_and_it_is_the_only_post_the_fake_api_takes():
    assert post(GOOD, who=None)[0] == 401
    assert post(GOOD, who="admin")[0] == 403
    assert post(GOOD, who="expired")[0] == 401
    assert post(GOOD, who="broken")[0] == 500
    for path in ("/api/trades", "/api/admin/kill-switch", "/api/proposals/abc/approve",
                 "/api/user/credentials"):
        assert post(GOOD, path=path)[0] == 405
    assert fb.handle("PUT", "/api/proposals", {}, f"Bearer {fb.TOKENS['asha']}", GOOD)[0] == 405
    assert fb.handle("DELETE", "/api/trades", {}, f"Bearer {fb.TOKENS['asha']}")[0] == 405