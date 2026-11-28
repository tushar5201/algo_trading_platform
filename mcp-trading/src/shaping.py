"""Whitelists: the model only ever sees these fields. Everything else is dropped."""
from __future__ import annotations

from typing import Any

TRADE_FIELDS = (
    "_id", "strategyName", "symbol", "side", "status", "qty", "price", "exitPrice", "pnl",
    "stopLoss", "takeProfit", "exitReason", "confidence", "executedAt", "closedAt", "createdAt",
)
AI_REVIEW_FIELDS = (
    "status", "summary", "bullets", "riskNotes", "whatWorked", "whatDidnt", "confidence",
)
_MAX_TEXT = 300


def _clip(v: Any) -> Any:
    if isinstance(v, str):
        return v[:_MAX_TEXT]
    if isinstance(v, list):
        return [_clip(x) for x in v[:10]]
    return v


def trade(t: dict[str, Any], *, with_review: bool = False) -> dict[str, Any]:
    out = {k: t[k] for k in TRADE_FIELDS if k in t}
    if t.get("errorMessage"):
        out["errorMessage"] = _clip(t["errorMessage"])
    if with_review and isinstance(t.get("aiReview"), dict):
        out["aiReview"] = {k: _clip(t["aiReview"][k]) for k in AI_REVIEW_FIELDS
                           if k in t["aiReview"]}
    return out


def pnl(payload: dict[str, Any]) -> dict[str, Any]:
    data = payload.get("data") or {}
    return {
        "summary": data.get("summary", {}),
        "byStrategy": (data.get("byStrategy") or [])[:10],
        "byDay": (data.get("byDay") or [])[-14:],
        "cached": bool(payload.get("cached")),
    }


def risk(me: dict[str, Any]) -> dict[str, Any]:
    u = me.get("data") or {}
    limits = u.get("riskLimits") or {}
    return {
        "maxDailyLoss": limits.get("maxDailyLoss"),
        "maxDailyTrades": limits.get("maxDailyTrades"),
        "autoTrading": u.get("autoTrading"),
    }


def kotak(payload: dict[str, Any]) -> dict[str, Any]:
    d = payload.get("data") or {}
    return {
        "hasActiveSession": bool(d.get("hasActiveSession")),
        "expiresInMinutes": d.get("expiresInMinutes", 0),
        "lastError": _clip(d.get("lastError")),
    }


def health(payload: dict[str, Any]) -> dict[str, Any]:
    checks = {name: (c or {}).get("status") for name, c in (payload.get("checks") or {}).items()}
    return {"status": payload.get("status"), "checks": checks,
            "killSwitchActive": bool(payload.get("killSwitchActive"))}
