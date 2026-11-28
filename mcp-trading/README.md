# mcp-trading

Read-only MCP server that lets the chat agent look at one user's trading data.
It calls the existing Fastify REST API **as that user** (their own JWT), so the backend's auth,
roles and rate limits still apply. There is no write tool, by design.

| Tool | Backend endpoint | Notes |
|---|---|---|
| `get_pnl_summary` | `GET /api/trades/pnl` | Redis cached |
| `list_trades` | `GET /api/trades` | limit max 20 (each call reads MongoDB) |
| `get_trade` | `GET /api/trades/:id` | includes AI review |
| `get_kotak_status` | `GET /api/user/kotak/auth-status?peek=true` | `peek` keeps the user's error intact |
| `list_my_strategies` | `GET /api/user/strategies` | |
| `get_risk_status` | `GET /api/auth/me` | only risk limits and autoTrading |
| `get_health` | `GET /api/admin/health` | admin only (backend returns 403 otherwise) |

## Safety rules (enforced by tests)
- Only `GET`. Tool names contain no order, kill, toggle or credential verbs.
- The token is read from the MCP request header, forwarded as is, never logged or stored.
- The model only sees whitelisted fields (see `shaping.py`). Order ids, user ids, broker tokens,
  AI-review internals and raw error text from the backend never reach it.
- Backend errors become short generic messages. No stack traces or hosts.
- Never wrap `/api/user/credentials`, `toggle-trading`, `kill-switch`, `trigger-strategy`.

## Run
```bash
pip install -e ".[dev]" && pytest -q
TRADING_API_URL=http://localhost:3000 python -m mcp_trading   # serves http://127.0.0.1:8002/mcp
```
