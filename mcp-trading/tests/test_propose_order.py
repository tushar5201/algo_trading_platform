"""propose_order: the one tool that is not read-only. It creates a draft and places nothing."""
import httpx
import pytest
from conftest import TOKEN, USER_TOKEN
from fastmcp.exceptions import ToolError

from mcp_trading import backend

ARGS = {"symbol": "TCS", "side": "BUY", "qty": 5, "limit_price": 4000, "stop_loss": 3950,
        "take_profit": 4100}
PROPOSAL = {"id": "p1", "status": "PENDING", "symbol": "TCS", "side": "BUY", "qty": 5,
            "limitPrice": 4000, "stopLoss": 3950, "takeProfit": 4100, "notional": 20000,
            "expiresAt": "2026-12-19T10:00:00Z",
            # fields the model must never see
            "userId": "u2", "paramsHash": "abc", "orderType": "LIMIT", "productType": "MIS",
            "resultMessage": "internal"}


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv("MANUAL_ORDERS_ENABLED", "true")


def answer(status=201, body=None):
    return lambda request: httpx.Response(status, json=body if body is not None
                                          else {"success": True, "data": {"proposal": PROPOSAL}})


async def names(client, token):
    async with client(token) as c:
        return {t.name for t in await c.list_tools()}


# ---- who is offered the tool

async def test_it_is_not_offered_while_manual_orders_are_off(client):
    assert "propose_order" not in await names(client, USER_TOKEN)
    assert "propose_order" not in await names(client, TOKEN)


async def test_it_is_offered_to_a_user_when_switched_on(client, on):
    assert "propose_order" in await names(client, USER_TOKEN)


async def test_it_is_never_offered_to_an_admin_or_to_a_caller_without_a_role(client, on):
    assert "propose_order" not in await names(client, TOKEN)      # an admin
    assert "propose_order" not in await names(client, None)       # no token at all


@pytest.mark.parametrize("flag", [None, "false", "0", "yes", ""])
async def test_only_the_word_true_switches_it_on(client, monkeypatch, flag):
    if flag is None:
        monkeypatch.delenv("MANUAL_ORDERS_ENABLED", raising=False)
    else:
        monkeypatch.setenv("MANUAL_ORDERS_ENABLED", flag)
    assert "propose_order" not in await names(client, USER_TOKEN)


async def test_calling_it_while_hidden_is_refused_and_sends_nothing(client, fake, monkeypatch):
    async with client(USER_TOKEN) as c:
        with pytest.raises(ToolError, match="switched off"):
            await c.call_tool("propose_order", ARGS)
    monkeypatch.setenv("MANUAL_ORDERS_ENABLED", "true")
    async with client(TOKEN) as c:
        with pytest.raises(ToolError, match="Not allowed for your role"):
            await c.call_tool("propose_order", ARGS)
    assert fake.requests == []


async def test_it_is_the_only_tool_that_is_not_read_only(client, on):
    async with client(USER_TOKEN) as c:
        tools = await c.list_tools()
    writers = [t for t in tools if not (t.annotations and t.annotations.readOnlyHint)]
    assert [t.name for t in writers] == ["propose_order"]
    assert writers[0].annotations.destructiveHint is False


# ---- what it sends and what the model gets back

async def test_it_posts_one_draft_as_the_user_and_returns_only_safe_fields(client, fake, on):
    fake.override = answer()
    async with client(USER_TOKEN) as c:
        data = (await c.call_tool("propose_order", ARGS)).data
    assert len(fake.requests) == 1
    req = fake.requests[0]
    assert req.method == "POST" and req.url.path == "/api/proposals"
    assert req.headers["authorization"] == f"Bearer {USER_TOKEN}"
    import json
    assert json.loads(req.content) == {
        "symbol": "TCS", "side": "BUY", "qty": 5, "orderType": "LIMIT",
        "limitPrice": 4000, "stopLoss": 3950, "takeProfit": 4100}
    assert data["id"] == "p1" and data["status"] == "PENDING" and data["notional"] == 20000
    assert not {"userId", "paramsHash", "orderType", "productType", "resultMessage"} & set(data)
    assert "DRAFT ONLY" in data["note"] and "Nothing has been placed" in data["note"]


@pytest.mark.parametrize("status,body,expected", [
    (403, {"message": "Manual orders are switched off"}, "switched off"),
    (403, {"message": "RELIANCE is not enabled for manual orders"}, "RELIANCE is not enabled"),
    (400, {"message": "Order value 60000 is above the limit of 50000"}, "Order value 60000"),
    (429, {"message": "Daily limit of 5 manual orders reached"}, "Daily limit of 5"),
    (409, {"message": "Already decided"}, "Already decided"),
    (401, {"message": "token details"}, "session has expired"),
    (500, {"message": "stack trace and secrets"}, "had an error"),
])
async def test_backend_answers_become_clear_safe_messages(client, fake, on, status, body, expected):
    fake.override = answer(status, body)
    async with client(USER_TOKEN) as c:
        with pytest.raises(ToolError, match=expected) as e:
            await c.call_tool("propose_order", ARGS)
    assert "secrets" not in str(e.value) and "token details" not in str(e.value)


async def test_a_long_or_odd_backend_message_is_clipped_and_cleaned(client, fake, on):
    fake.override = answer(400, {"message": "bad\x00\x1b[31m " + "x" * 500})
    async with client(USER_TOKEN) as c:
        with pytest.raises(ToolError) as e:
            await c.call_tool("propose_order", ARGS)
    text = str(e.value)
    assert "\x00" not in text and "\x1b" not in text and len(text) < 300


async def test_an_answer_that_is_not_json_is_a_clear_error(client, fake, on):
    fake.override = lambda request: httpx.Response(201, content=b"<html>")
    async with client(USER_TOKEN) as c:
        with pytest.raises(ToolError, match="unreadable"):
            await c.call_tool("propose_order", ARGS)


# ---- bad arguments never reach the backend

@pytest.mark.parametrize("bad", [
    {"side": "HOLD"}, {"qty": 0}, {"qty": -3}, {"qty": 1.5}, {"limit_price": 0},
    {"limit_price": -1},
    {"stop_loss": 0}, {"take_profit": -5}, {"symbol": "TCS; DROP"}, {"symbol": ""},
    {"symbol": "A" * 21}, {"limit_price": 10_000_000},
])
async def test_bad_arguments_are_refused_before_any_request(client, fake, on, bad):
    async with client(USER_TOKEN) as c:
        with pytest.raises(ToolError):
            await c.call_tool("propose_order", {**ARGS, **bad})
    assert fake.requests == []


async def test_the_model_cannot_choose_order_type_exchange_or_product(client, fake, on):
    fake.override = answer()
    async with client(USER_TOKEN) as c:
        for extra in ({"order_type": "MARKET"}, {"exchange": "BSE"}, {"product_type": "CNC"}):
            with pytest.raises(ToolError):
                await c.call_tool("propose_order", {**ARGS, **extra})
    assert fake.requests == []


# ---- the client itself

async def test_post_json_refuses_every_path_except_the_proposal_one(fake):
    for path in ("/api/trades", "/api/admin/kill-switch", "/api/proposals/abc/approve",
                 "/api/proposals/", "api/proposals", "/api/proposals?x=1", "http://evil/api/proposals"):
        with pytest.raises(ToolError, match="Not allowed"):
            await backend.post_json(path, {})
    assert fake.requests == []