"""Read-only MCP tools for the trading platform. There is deliberately NO write tool here."""
from __future__ import annotations

import logging
import re
from typing import Annotated, Literal

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_headers
from fastmcp.server.middleware import Middleware
from pydantic import Field

from . import backend, shaping
from .roles import ADMIN_TOOLS, role_from_token


class _QuietClientDisconnect(logging.Filter):
    """Drop only the harmless 'client closed its session' error the MCP library logs.

    The agent opens a short-lived MCP session per request, so this fires on every chat.
    Real errors keep flowing.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        exc = record.exc_info[1] if record.exc_info else None
        return not (
            record.getMessage().startswith("Error in standalone SSE writer")
            and type(exc).__name__ == "ClosedResourceError"
        )


logging.getLogger("mcp.server.streamable_http").addFilter(_QuietClientDisconnect())



def _caller_role() -> str | None:
    header = get_http_headers(include={"authorization"}).get("authorization", "")
    scheme, _, token = header.partition(" ")
    return role_from_token(token.strip()) if scheme.lower() == "bearer" else None


class AdminToolsOnlyForAdmins(Middleware):
    """Least privilege: a normal user is never offered an admin tool, so nothing the model reads
    (a poisoned broker message, a clever prompt) can talk it into calling one."""

    async def on_list_tools(self, context, call_next):
        tools = await call_next(context)
        if _caller_role() == "admin":
            return tools
        return [t for t in tools if t.name not in ADMIN_TOOLS]

    async def on_call_tool(self, context, call_next):
        if context.message.name in ADMIN_TOOLS and _caller_role() != "admin":
            raise ToolError("Not allowed for your role.")
        return await call_next(context)


mcp = FastMCP("trading")
mcp.add_middleware(AdminToolsOnlyForAdmins())
RO = {"readOnlyHint": True, "openWorldHint": False}
TradeStatus = Literal[
    "PENDING", "EXECUTED", "EXIT_PENDING", "CLOSED", "FAILED", "CANCELED", "NEEDS_REVIEW"
]
_OBJECT_ID = re.compile(r"^[a-fA-F0-9]{24}$")
MAX_TRADES = 20  # every list call reads MongoDB (Atlas free tier ~100 ops/s), keep it small


@mcp.tool(annotations=RO)
async def get_pnl_summary() -> dict:
    """Profit and loss summary: totals, win rate, best/worst trade, by strategy, last 14 days."""
    return shaping.pnl(await backend.get_json("/api/trades/pnl"))


@mcp.tool(annotations=RO)
async def list_trades(
    status: TradeStatus | None = None,
    strategy: Annotated[str | None, Field(max_length=64)] = None,
    limit: Annotated[int, Field(ge=1, le=MAX_TRADES)] = 10,
    page: Annotated[int, Field(ge=1, le=50)] = 1,
) -> dict:
    """List my recent trades, newest first. Optional filters: status, strategy name."""
    params: dict = {"limit": limit, "page": page}
    if status:
        params["status"] = status
    if strategy:
        params["strategy"] = strategy
    data = (await backend.get_json("/api/trades", params)).get("data") or {}
    return {
        "trades": [shaping.trade_row(t) for t in data.get("trades", [])[:MAX_TRADES]],
        "total": data.get("total"),
        "page": data.get("page"),
        "totalPages": data.get("totalPages"),
    }


@mcp.tool(annotations=RO)
async def get_trade(trade_id: Annotated[str, Field(description="24-character trade id")]) -> dict:
    """Details of one of my trades, including the AI review if there is one."""
    if not _OBJECT_ID.match(trade_id):
        raise ToolError("Invalid trade id. Use the _id from list_trades.")
    data = (await backend.get_json(f"/api/trades/{trade_id}")).get("data") or {}
    return shaping.trade(data, with_review=True)


@mcp.tool(annotations=RO)
async def get_kotak_status() -> dict:
    """Is my Kotak broker session active, minutes left, and the last login error if any."""
    return shaping.kotak(await backend.get_json("/api/user/kotak/auth-status", {"peek": "true"}))


@mcp.tool(annotations=RO)
async def list_my_strategies() -> dict:
    """Names of the strategies assigned to me."""
    data = (await backend.get_json("/api/user/strategies")).get("data") or {}
    return {"assignedStrategies": data.get("assignedStrategies", [])}


@mcp.tool(annotations=RO)
async def get_risk_status() -> dict:
    """My risk limits (max daily loss, max daily trades) and whether auto trading is on."""
    return shaping.risk(await backend.get_json("/api/auth/me"))


@mcp.tool(annotations=RO)
async def get_health() -> dict:
    """Platform health (admin only): database, cache, overall status, global kill switch."""
    return shaping.health(await backend.get_json("/api/admin/health"))
