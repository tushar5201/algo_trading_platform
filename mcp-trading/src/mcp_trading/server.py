"""MCP tools for the trading platform. Everything is read-only except propose_order, which only
creates a DRAFT for the user to approve. There is deliberately no tool that places an order."""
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
from .roles import ADMIN_TOOLS, DRAFT_TOOLS, manual_orders_enabled, role_from_token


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
    """Least privilege: a caller is never offered a tool that is not for them, so nothing the model
    reads (a poisoned broker message, a clever prompt) can talk it into calling one.

    Admin tools go to admins only. The draft tool goes to users only, and only while manual orders
    are switched on. The backend checks the same rules again on every call.
    """

    @staticmethod
    def _refusal(name: str) -> str | None:
        role = _caller_role()
        if name in ADMIN_TOOLS and role != "admin":
            return "Not allowed for your role."
        if name in DRAFT_TOOLS:
            if not manual_orders_enabled():
                return "Manual orders are switched off."
            if role != "user":
                return "Not allowed for your role."
        return None

    async def on_list_tools(self, context, call_next):
        tools = await call_next(context)
        return [t for t in tools if self._refusal(t.name) is None]

    async def on_call_tool(self, context, call_next):
        refusal = self._refusal(context.message.name)
        if refusal:
            raise ToolError(refusal)
        return await call_next(context)


mcp = FastMCP("trading")
mcp.add_middleware(AdminToolsOnlyForAdmins())
RO = {"readOnlyHint": True, "openWorldHint": False}
DRAFT = {
    "readOnlyHint": False, "destructiveHint": False,
    "idempotentHint": False, "openWorldHint": False,
}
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


@mcp.tool(annotations=DRAFT)
async def propose_order(
    symbol: Annotated[
        str, Field(pattern=r"^[A-Za-z0-9&-]{1,20}$", description="NSE symbol, for example TCS")
    ],
    side: Literal["BUY", "SELL"],
    qty: Annotated[int, Field(ge=1, le=100000, description="Number of shares")],
    limit_price: Annotated[float, Field(gt=0, le=1_000_000, description="Limit price, rupees")],
    stop_loss: Annotated[float, Field(gt=0, le=1_000_000, description="Stop loss price, rupees")],
    take_profit: Annotated[float, Field(gt=0, le=1_000_000, description="Take profit, rupees")],
) -> dict:
    """Create a DRAFT limit order for the user to approve. This places nothing. The user has to open
    the approval card and confirm with their password. Use it only when the user clearly asks to buy
    or sell and has told you the symbol, quantity, limit price, stop loss and take profit. If any of
    them is missing, ask for it. Never guess a value."""
    body = {
        "symbol": symbol, "side": side, "qty": qty, "orderType": "LIMIT",
        "limitPrice": limit_price, "stopLoss": stop_loss, "takeProfit": take_profit,
    }
    return shaping.proposal(await backend.post_json("/api/proposals", body))