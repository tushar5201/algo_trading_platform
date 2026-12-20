"""Thin, safe client for the trading REST API. Forwards the caller's own token, never logs it."""
from __future__ import annotations

import logging
import os
from typing import Any

import httpx
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_headers

log = logging.getLogger("mcp_trading")
logging.getLogger("httpx").setLevel(logging.WARNING)  # httpx can log URLs, keep it quiet

MAX_BODY_BYTES = 1_000_000
_transport: httpx.AsyncBaseTransport | None = None  # tests inject a mock transport here


def set_transport(t: httpx.AsyncBaseTransport | None) -> None:
    global _transport
    _transport = t


def _base_url() -> str:
    return os.getenv("TRADING_API_URL", "http://backend:3000").rstrip("/")


def caller_authorization() -> str:
    """The Authorization header of THIS MCP request (the end user's own JWT)."""
    auth = get_http_headers(include={"authorization"}).get("authorization", "")
    if not auth.lower().startswith("bearer ") or len(auth) < 15:
        raise ToolError("Not authenticated. Please log in again.")
    return auth


_HTTP_MESSAGES = {
    400: "The request was rejected as invalid.",
    401: "Your session has expired. Please log in again.",
    403: "Not allowed for your role.",
    404: "Not found.",
    429: "Too many requests. Please wait a moment.",
}


# The only paths a POST may go to. Anything else is refused here, before a request is made.
_POST_ALLOWED = frozenset({"/api/proposals"})
# Our own backend's plain refusals ("TCS is not enabled for manual orders"). The model needs the
# reason to tell the user why a draft was refused. Other statuses keep the generic text above.
_SURFACE_MESSAGE = {400, 403, 409, 429}
_MAX_MESSAGE = 200


def _backend_message(resp: httpx.Response) -> str | None:
    try:
        text = resp.json().get("message")
    except (ValueError, AttributeError):
        return None
    if not isinstance(text, str) or not text.strip():
        return None
    return "".join(ch for ch in text if ch.isprintable())[:_MAX_MESSAGE]


async def get_json(path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """GET one backend path as the calling user. Only safe, generic errors reach the model."""
    headers = {"Authorization": caller_authorization(), "Accept": "application/json"}
    try:
        async with httpx.AsyncClient(
            base_url=_base_url(), timeout=httpx.Timeout(8.0), transport=_transport
        ) as client:
            resp = await client.get(path, params=params, headers=headers)
    except httpx.HTTPError as e:
        log.warning("backend unreachable: %s", type(e).__name__)
        raise ToolError("The trading service is unreachable right now.") from e
    if resp.status_code in _HTTP_MESSAGES:
        raise ToolError(_HTTP_MESSAGES[resp.status_code])
    if resp.status_code >= 400:
        log.warning("backend error %s on %s", resp.status_code, path)
        raise ToolError("The trading service had an error. Try again shortly.")
    if len(resp.content) > MAX_BODY_BYTES:
        raise ToolError("Response too large.")
    try:
        body = resp.json()
    except ValueError as e:
        raise ToolError("The trading service returned an unreadable response.") from e
    return body if isinstance(body, dict) else {"data": body}


async def post_json(path: str, body: dict[str, Any]) -> dict[str, Any]:
    """POST one allowed backend path as the calling user. Used only to create a draft."""
    if path not in _POST_ALLOWED:
        raise ToolError("Not allowed.")
    headers = {"Authorization": caller_authorization(), "Accept": "application/json"}
    try:
        async with httpx.AsyncClient(
            base_url=_base_url(), timeout=httpx.Timeout(8.0), transport=_transport
        ) as client:
            resp = await client.post(path, json=body, headers=headers)
    except httpx.HTTPError as e:
        log.warning("backend unreachable: %s", type(e).__name__)
        raise ToolError("The trading service is unreachable right now.") from e
    if resp.status_code in _SURFACE_MESSAGE:
        raise ToolError(_backend_message(resp) or _HTTP_MESSAGES.get(resp.status_code, "Refused."))
    if resp.status_code in _HTTP_MESSAGES:
        raise ToolError(_HTTP_MESSAGES[resp.status_code])
    if resp.status_code >= 400:
        log.warning("backend error %s on %s", resp.status_code, path)
        raise ToolError("The trading service had an error. Try again shortly.")
    try:
        data = resp.json()
    except ValueError as e:
        raise ToolError("The trading service returned an unreadable response.") from e
    return data if isinstance(data, dict) else {"data": data}