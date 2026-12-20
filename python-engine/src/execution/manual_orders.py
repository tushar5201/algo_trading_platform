"""Manual orders, the engine side.

The user approved an order in the chat (backend: services/orderProposal.service.ts). The backend only
puts a small job on the "manual-orders" queue that points at the proposal. This module treats the
proposal document in Mongo as the single source of truth for the order and puts it through the same
OrderManager as every strategy order (kill switches, risk limits, margin, write-ahead trade record,
protective stop).

Rules kept here, in code:
  - at most once: the proposal is claimed with one atomic step, QUEUED to EXECUTING. A second job,
    a replay or a stalled job that comes back finds it already taken and does nothing.
  - the order data must match its fingerprint (paramsHash). If someone changed the document after the
    approval, nothing is sent.
  - an approval that is too old is refused: the price the user saw is no longer the price.
  - it is switched off unless MANUAL_ORDERS_ENABLED=true, even for a job that is already queued.
  - process() never raises. A retry could place the order twice.
"""
import hashlib
import json
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import structlog
from bson import ObjectId
from pymongo import ReturnDocument

from src.broker.factory import create_broker, load_user_credentials
from src.config.settings import settings
from src.db.audit import write_audit
from src.db.mongo import get_db
from src.execution.order_manager import OrderManager
from src.execution.signal import Exchange, OrderType, ProductType, Signal, SignalAction

log = structlog.get_logger()

MANUAL_QUEUE = "manual-orders"
PROPOSALS = "orderproposals"
STRATEGY_NAME = "manual"

# Where a failed order should send the user. Used when the broker may have the order.
CHECK_BROKER = " Check your broker app: the order may exist."


def _js_number(value: Any) -> str:
    """A number the way JavaScript's JSON.stringify writes it (4000, not 4000.0)."""
    if isinstance(value, bool):
        raise TypeError("not a number")
    if isinstance(value, int):
        return str(value)
    v = float(value)
    return str(int(v)) if v.is_integer() else repr(v)


def hash_params(user_id: str, p: dict) -> str:
    """Must give the same value as hashParams() in the backend: the same fields in the same order,
    written the same way. Both sides are pinned to the same test vectors."""
    parts = [
        json.dumps(user_id), json.dumps(p["symbol"]), json.dumps(p["side"]), _js_number(p["qty"]),
        json.dumps(p["orderType"]), json.dumps(p["productType"]), json.dumps(p["exchange"]),
        _js_number(p["limitPrice"]), _js_number(p["stopLoss"]), _js_number(p["takeProfit"]),
    ]
    return hashlib.sha256(("[" + ",".join(parts) + "]").encode("utf-8")).hexdigest()


def build_signal(proposal: dict, proposal_id: str) -> Signal:
    # No "entry_price" in metadata on purpose: the exit levels stay exactly what the user approved
    # (rebase_exit_levels only moves them for strategies that set entry_price).
    return Signal(
        action=SignalAction(proposal["side"]),
        symbol=proposal["symbol"],
        qty=int(proposal["qty"]),
        price=float(proposal["limitPrice"]),
        order_type=OrderType(proposal["orderType"]),
        product_type=ProductType(proposal["productType"]),
        exchange=Exchange(proposal["exchange"]),
        strategy_name=STRATEGY_NAME,
        confidence=1.0,
        reason="Manual order approved by the user",
        stop_loss=float(proposal["stopLoss"]),
        take_profit=float(proposal["takeProfit"]),
        metadata={"source": "manual", "proposal_id": proposal_id},
    )


class ManualOrderProcessor:
    def __init__(self, order_manager: Optional[OrderManager] = None) -> None:
        self.order_manager = order_manager or OrderManager()

    async def process(self, data: dict) -> dict:
        proposal_id = str(data.get("proposalId") or "")
        try:
            return await self._process(data, proposal_id)
        except Exception as e:  # never raise: a retry could place the order twice
            log.error("manual_order.unexpected", proposal_id=proposal_id, error=str(e), exc_info=True)
            await self._finish(proposal_id, "FAILED", "Unexpected error." + CHECK_BROKER)
            return {"status": "failed", "reason": "unexpected error"}

    async def _process(self, data: dict, proposal_id: str) -> dict:
        user_id = str(data.get("userId") or "")
        if not (ObjectId.is_valid(proposal_id) and ObjectId.is_valid(user_id)):
            log.warning("manual_order.bad_job", proposal_id=proposal_id)
            return {"status": "skipped", "reason": "bad job"}

        db = await get_db()
        now = datetime.now(timezone.utc)
        # The one step that makes this run at most once.
        proposal = await db[PROPOSALS].find_one_and_update(
            {"_id": ObjectId(proposal_id), "userId": ObjectId(user_id), "status": "QUEUED"},
            {"$set": {"status": "EXECUTING", "startedAt": now}},
            return_document=ReturnDocument.AFTER,
        )
        if not proposal:
            log.warning("manual_order.not_queued", proposal_id=proposal_id)
            return {"status": "skipped", "reason": "proposal is not queued"}

        refusal = self._refusal(proposal, user_id, data.get("paramsHash"), now)
        if refusal:
            return await self._fail(proposal_id, user_id, refusal, "Nothing was sent to the broker.")

        try:
            credentials = await load_user_credentials(user_id)
        except Exception:
            return await self._fail(proposal_id, user_id, "Your broker credentials are not available.",
                                    "Nothing was sent to the broker.")

        try:
            broker = await create_broker(user_id, credentials)
        except Exception as e:
            return await self._fail(proposal_id, user_id, "Could not log in to the broker: " + str(e),
                                    "Nothing was sent to the broker.")

        try:
            signal = build_signal(proposal, proposal_id)
            result = await self.order_manager.execute(
                signal=signal, user_id=user_id, broker=broker, credentials=credentials)
        finally:
            await broker.close()

        return await self._record_result(proposal_id, user_id, proposal, result)

    def _refusal(self, proposal: dict, user_id: str, job_hash: Optional[str], now: datetime) -> Optional[str]:
        if not settings.manual_orders_enabled:
            return "Manual orders are switched off."
        stored = proposal.get("paramsHash")
        if not stored or stored != hash_params(user_id, proposal) or (job_hash and job_hash != stored):
            return "The order does not match its fingerprint."
        approved_at = proposal.get("approvedAt")
        if not isinstance(approved_at, datetime):
            return "The proposal has no approval time."
        if approved_at.tzinfo is None:
            approved_at = approved_at.replace(tzinfo=timezone.utc)
        if now - approved_at > timedelta(seconds=settings.manual_order_max_age_seconds):
            return "The approval is too old. Ask for a new proposal."
        return None

    async def _fail(self, proposal_id: str, user_id: str, reason: str, tail: str) -> dict:
        await self._finish(proposal_id, "FAILED", (reason + " " + tail).strip())
        await write_audit(user_id, "MANUAL_ORDER_REFUSED", {"proposal_id": proposal_id, "reason": reason})
        return {"status": "failed", "reason": reason}

    async def _record_result(self, proposal_id: str, user_id: str, proposal: dict, result: dict) -> dict:
        trade_id = result.get("trade_id")
        if result.get("success"):
            msg = "{} {} {} placed, filled at {}.".format(
                proposal["side"], proposal["qty"], proposal["symbol"], result.get("fill_price"))
            await self._finish(proposal_id, "DONE", msg, trade_id)
            await write_audit(user_id, "MANUAL_ORDER_DONE", {"proposal_id": proposal_id, "trade_id": trade_id})
            return {"status": "done", "trade_id": trade_id}

        stage = result.get("stage", "unknown")
        msg = "Not placed ({}): {}.".format(stage, result.get("reason"))
        if stage in ("uncertain", "fill", "unknown"):
            msg += CHECK_BROKER
        await self._finish(proposal_id, "FAILED", msg, trade_id)
        await write_audit(user_id, "MANUAL_ORDER_FAILED",
                          {"proposal_id": proposal_id, "stage": stage, "trade_id": trade_id})
        return {"status": "failed", "stage": stage, "trade_id": trade_id}

    async def _finish(self, proposal_id: str, status: str, message: str, trade_id: Optional[str] = None) -> None:
        if not ObjectId.is_valid(proposal_id):
            return
        fields: dict = {"status": status, "resultMessage": message, "finishedAt": datetime.now(timezone.utc)}
        if trade_id and ObjectId.is_valid(str(trade_id)):
            fields["tradeId"] = ObjectId(str(trade_id))
        try:
            db = await get_db()
            await db[PROPOSALS].update_one({"_id": ObjectId(proposal_id)}, {"$set": fields})
        except Exception as e:
            log.error("manual_order.finish_failed", proposal_id=proposal_id, error=str(e))