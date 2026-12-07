import logging
import re

import httpx
import pytest
from conftest import TOKEN
from fastmcp.exceptions import ToolError

READ_TOOLS = {"get_pnl_summary", "list_trades", "get_trade", "get_kotak_status",
              "list_my_strategies", "get_risk_status", "get_health"}
FORBIDDEN_WORDS = re.compile(r"place|order|buy|sell|cancel|kill|toggle|credential|trigger|update",
                             re.I)
TRADE_ID = "64b0c0ffee0000000000abcd"


async def test_exactly_the_read_tools_and_all_read_only(client):
    async with client() as c:
        tools = await c.list_tools()
    assert {t.name for t in tools} == READ_TOOLS
    assert all(t.annotations and t.annotations.readOnlyHint for t in tools)
    assert not [t.name for t in tools if FORBIDDEN_WORDS.search(t.name)]


async def test_every_tool_only_issues_GET_and_forwards_the_users_own_token(client, fake):
    async with client() as c:
        await c.call_tool("get_pnl_summary", {})
        await c.call_tool("list_trades", {})
        await c.call_tool("get_trade", {"trade_id": TRADE_ID})
        await c.call_tool("get_kotak_status", {})
        await c.call_tool("list_my_strategies", {})
        await c.call_tool("get_risk_status", {})
        await c.call_tool("get_health", {})
    assert len(fake.requests) == 7
    assert {r.method for r in fake.requests} == {"GET"}
    assert all(r.headers["authorization"] == f"Bearer {TOKEN}" for r in fake.requests)


async def test_pnl_trims_lists_and_keeps_summary(client):
    async with client() as c:
        d = (await c.call_tool("get_pnl_summary", {})).data
    assert d["summary"]["totalPnl"] == 1200 and d["cached"] is True
    assert len(d["byStrategy"]) == 10 and len(d["byDay"]) == 14
    assert d["byDay"][-1] == {"day": "d29"}  # most recent kept


async def test_list_trades_whitelists_fields_and_forwards_filters(client, fake):
    async with client() as c:
        d = (await c.call_tool("list_trades", {"status": "CLOSED", "limit": 5, "page": 2,
                                               "strategy": "ema"})).data
    q = dict(fake.requests[0].url.params)
    assert q == {"limit": "5", "page": "2", "status": "CLOSED", "strategy": "ema"}
    t = d["trades"][0]
    assert t["symbol"] == "RELIANCE" and t["pnl"] == 495
    for leaked in ("userId", "orderId", "slOrderId", "exitOrderId", "symbolToken", "metadata",
                   "aiReview", "brokerSymbol"):
        assert leaked not in t
    assert len(t["errorMessage"]) == 300


@pytest.mark.parametrize("args", [{"limit": 500}, {"limit": 0}, {"page": 0}, {"status": "HACKED"},
                                  {"strategy": "x" * 65}])
async def test_list_trades_rejects_bad_input_without_touching_the_backend(client, fake, args):
    async with client() as c:
        with pytest.raises(ToolError):
            await c.call_tool("list_trades", args)
    assert fake.requests == []


async def test_get_trade_returns_review_without_internals(client):
    async with client() as c:
        d = (await c.call_tool("get_trade", {"trade_id": TRADE_ID})).data
    assert d["aiReview"]["summary"] == "Clean trend entry."
    assert set(d["aiReview"]) <= {"status", "summary", "bullets", "riskNotes", "whatWorked",
                                  "whatDidnt", "confidence"}
    assert "model" not in d["aiReview"] and "error" not in d["aiReview"]
    assert "orderId" not in d and "userId" not in d


@pytest.mark.parametrize("bad", ["../admin/users", "123", "zzzzzzzzzzzzzzzzzzzzzzzz", ""])
async def test_get_trade_rejects_bad_ids_before_calling_backend(client, fake, bad):
    async with client() as c:
        with pytest.raises(ToolError, match="Invalid trade id|validation"):
            await c.call_tool("get_trade", {"trade_id": bad})
    assert fake.requests == []


async def test_kotak_status_uses_peek_so_it_does_not_consume_the_error(client, fake):
    async with client() as c:
        d = (await c.call_tool("get_kotak_status", {})).data
    assert fake.requests[0].url.params["peek"] == "true"
    assert d["hasActiveSession"] is True and len(d["lastError"]) == 300


async def test_risk_status_exposes_only_limits_and_autotrading(client):
    async with client() as c:
        d = (await c.call_tool("get_risk_status", {})).data
    assert d == {"maxDailyLoss": 50000, "maxDailyTrades": 50, "autoTrading": True}


async def test_health_drops_internal_error_strings(client):
    async with client() as c:
        d = (await c.call_tool("get_health", {})).data
    assert d["checks"] == {"mongodb": "up", "redis": "down"}
    assert "ECONNREFUSED" not in str(d)


@pytest.mark.parametrize("status,expected", [
    (401, "session has expired"), (403, "Not allowed for your role"), (404, "Not found"),
    (429, "Too many requests"), (500, "trading service had an error"),
])
async def test_backend_errors_become_safe_messages(client, fake, status, expected):
    fake.override = lambda r: httpx.Response(status, text="SECRET-STACKTRACE db=10.0.0.5")
    async with client() as c:
        with pytest.raises(ToolError, match=expected) as e:
            await c.call_tool("get_pnl_summary", {})
    assert "SECRET-STACKTRACE" not in str(e.value)


async def test_unreachable_backend_is_a_safe_message(client, fake):
    def boom(request):
        raise httpx.ConnectError("connection refused 10.0.0.5:3000")
    fake.override = boom
    async with client() as c:
        with pytest.raises(ToolError, match="unreachable") as e:
            await c.call_tool("get_pnl_summary", {})
    assert "10.0.0.5" not in str(e.value)


async def test_missing_or_malformed_token_is_refused_without_calling_backend(client, fake):
    async with client(token=None) as c:
        with pytest.raises(ToolError, match="Not authenticated"):
            await c.call_tool("get_pnl_summary", {})
    async with client(token="x") as c:
        with pytest.raises(ToolError, match="Not authenticated"):
            await c.call_tool("get_risk_status", {})
    assert fake.requests == []


async def test_token_never_appears_in_any_log_line(client, fake, caplog):
    caplog.set_level(logging.DEBUG)
    fake.override = lambda r: httpx.Response(500, text="boom")
    async with client() as c:
        await c.call_tool("get_pnl_summary", {}, raise_on_error=False)
        await c.call_tool("get_trade", {"trade_id": TRADE_ID}, raise_on_error=False)
    text = "\n".join(f"{r.name} {r.getMessage()}" for r in caplog.records)
    assert TOKEN not in text and "super-secret-signature" not in text


async def test_health_reads_the_real_nested_shape_including_an_active_kill_switch(client, fake):
    """The real backend nests the answer under "data". A kill switch that is ON must say so."""
    fake.override = lambda request: httpx.Response(200, json={"success": True, "data": {
        "status": "degraded", "killSwitchActive": True,
        "checks": {"mongodb": {"status": "up"}, "redis": {"status": "down", "error": "x"}}}})
    async with client() as c:
        d = (await c.call_tool("get_health", {})).data
    assert d == {"status": "degraded", "killSwitchActive": True,
                 "checks": {"mongodb": "up", "redis": "down"}}
