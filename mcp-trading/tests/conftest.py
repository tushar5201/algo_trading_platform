import base64
import json
import socket
import threading
import time

import httpx
import pytest
import uvicorn
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport

from mcp_trading import backend
from mcp_trading.server import mcp


def make_jwt(**claims) -> str:
    """A token shaped like the backend's (header.payload.signature). The signature is fake."""
    def enc(d):
        raw = json.dumps(d, separators=(",", ":")).encode()
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    return f"{enc({'alg': 'HS256', 'typ': 'JWT'})}.{enc(claims)}.super-secret-signature-value"


TOKEN = make_jwt(userId="u1", role="admin")          # the default test caller is an admin
USER_TOKEN = make_jwt(userId="u2", role="user")

TRADE = {
    "_id": "64b0c0ffee0000000000abcd", "userId": "64b0c0ffee0000000000u111", "strategyName": "ema",
    "symbol": "RELIANCE", "brokerSymbol": "RELIANCE-EQ", "symbolToken": "2885", "side": "BUY",
    "orderId": "ORD-SECRET-1", "slOrderId": "SL-SECRET-2", "exitOrderId": "EX-SECRET-3",
    "status": "CLOSED", "qty": 10, "price": 2500.5, "exitPrice": 2550, "pnl": 495,
    "stopLoss": 2480, "takeProfit": 2560, "exitReason": "TP", "confidence": 0.7,
    "executedAt": "2026-11-20T04:00:00Z", "closedAt": "2026-11-20T05:00:00Z",
    "createdAt": "2026-11-20T03:59:00Z", "errorMessage": "x" * 1000,
    "metadata": {"internal": "do-not-leak"},
    "aiReview": {
        "status": "DONE", "summary": "Clean trend entry.", "bullets": ["a", "b"],
        "riskNotes": "tight stop", "whatWorked": "trend", "whatDidnt": "size", "confidence": 0.8,
        "model": "llama-secret-model", "promptVersion": "v9", "tokensIn": 1, "tokensOut": 2,
        "error": "internal-error-text", "userId": "64b0c0ffee0000000000u111",
    },
}


class FakeBackend:
    """Records every request and answers like the real Fastify API."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.override = None

    def reset(self):
        self.requests, self.override = [], None

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.override:
            return self.override(request)
        path = request.url.path
        if path == "/api/trades/pnl":
            return httpx.Response(200, json={"cached": True, "data": {
                "summary": {"totalPnl": 1200, "winRate": "60.0"},
                "byStrategy": [{"strategy": f"s{i}"} for i in range(15)],
                "byDay": [{"day": f"d{i}"} for i in range(30)]}})
        if path == "/api/trades":
            return httpx.Response(200, json={"success": True, "data": {
                "trades": [TRADE], "total": 1, "page": 1, "totalPages": 1}})
        if path.startswith("/api/trades/"):
            return httpx.Response(200, json={"success": True, "data": TRADE})
        if path == "/api/user/kotak/auth-status":
            return httpx.Response(200, json={"success": True, "data": {
                "hasActiveSession": True, "expiresInMinutes": 42, "lastError": "e" * 900}})
        if path == "/api/user/strategies":
            return httpx.Response(200, json={"success": True, "data": {
                "assignedStrategies": ["ema", "rsi"]}})
        if path == "/api/auth/me":
            return httpx.Response(200, json={"data": {
                "name": "Alice", "email": "alice@example.com", "role": "user", "status": "APPROVED",
                "autoTrading": True, "riskLimits": {"maxDailyLoss": 50000, "maxDailyTrades": 50}}})
        if path == "/api/admin/health":
            return httpx.Response(200, json={"success": True, "data": {
                "status": "degraded", "killSwitchActive": False,
                "checks": {"mongodb": {"status": "up"},
                           "redis": {"status": "down", "error": "ECONNREFUSED 10.0.0.5:6379"}}}})
        return httpx.Response(404, json={"error": "nope"})


@pytest.fixture(scope="session")
def fake():
    return FakeBackend()


@pytest.fixture(scope="session")
def server_url(fake):
    backend.set_transport(httpx.MockTransport(fake.handler))
    with socket.socket() as sk:
        sk.bind(("127.0.0.1", 0))
        port = sk.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(mcp.http_app(), port=port, log_level="warning"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}/mcp"
    server.should_exit = True
    backend.set_transport(None)


@pytest.fixture(autouse=True)
def _reset(fake):
    fake.reset()


@pytest.fixture
def client(server_url):
    def make(token: str | None = TOKEN):
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        return Client(StreamableHttpTransport(server_url, headers=headers))
    return make
