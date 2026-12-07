"""A tool answer the agent cuts in half is a silent wrong answer.

Found by the worst-case eval: list_trades(limit=20) was 7,043 characters, the agent read only the
first 4,000, so it saw 13 of 20 trades and could not tell which strategy made the best trade.
"""
import re
import sys
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest

from mcp_trading import backend, shaping

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "evals"))
import fixture_backend as fb  # noqa: E402


@pytest.fixture(autouse=True)
def fixture_api():
    def handler(request: httpx.Request) -> httpx.Response:
        status, body = fb.handle(request.method, request.url.path,
                                 parse_qs(request.url.query.decode()),
                                 request.headers.get("authorization", ""))
        return httpx.Response(status, json=body)

    previous = backend._transport
    backend.set_transport(httpx.MockTransport(handler))
    yield
    backend.set_transport(previous)


def agent_cap() -> int:
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    return int(re.search(r'AGENT_MAX_TOOL_RESULT_CHARS:\s*"?(\d+)', compose).group(1))


async def text_of(client, tool, args=None):
    async with client("eval-token-asha") as c:
        result = await c.call_tool(tool, args or {})
    return "".join(x.text for x in result.content if hasattr(x, "text"))


async def test_a_full_page_of_20_trades_fits_in_what_the_agent_reads(client):
    text = await text_of(client, "list_trades", {"limit": 20})
    assert text.count('"_id"') == 20
    assert len(text) < agent_cap() * 0.8, f"{len(text)} chars, agent reads {agent_cap()}"


async def test_every_tool_answer_fits_with_room_to_spare(client):
    for tool, args in [("get_pnl_summary", {}), ("get_kotak_status", {}), ("get_risk_status", {}),
                       ("list_my_strategies", {}),
                       ("get_trade", {"trade_id": fb.TRADES[12]["_id"]})]:
        assert len(await text_of(client, tool, args)) < agent_cap() * 0.5, tool


def test_list_rows_keep_what_people_ask_about_and_drop_the_rest():
    row = shaping.trade_row(fb.TRADES[3])
    for kept in ("_id", "strategyName", "symbol", "status", "pnl", "exitReason", "closedAt"):
        assert kept in row
    for dropped in shaping.LIST_ROW_DROP:
        assert dropped not in row
    assert "stopLoss" in shaping.trade(fb.TRADES[3])        # the detail view still has it
    failed = next(t for t in fb.TRADES if t["status"] == "FAILED")
    assert "errorMessage" in shaping.trade_row(failed)
