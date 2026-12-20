"""Manual orders, engine side: what happens to an order the user approved in the chat."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId

import src.execution.manual_orders as mo
import src.execution.order_manager as om
import src.queue.worker as qw
from src.broker.errors import KotakOrderUncertainError
from src.broker.kotak_neo import KotakAuthError
from src.execution.manual_orders import ManualOrderProcessor, hash_params
from src.execution.risk_manager import RiskCheckResult
from src.execution.validator import ValidationError
from tests.fakes import FakeDB, ScriptedBroker

USER = str(ObjectId())
OTHER = str(ObjectId())
FILLED = {"ORD1": {"status": "complete", "avg_price": 3999.0}}


def proposal_doc(**over):
    doc = {"_id": ObjectId(), "userId": ObjectId(USER), "status": "QUEUED", "symbol": "TCS", "side": "BUY",
           "qty": 5, "orderType": "LIMIT", "productType": "MIS", "exchange": "NSE", "limitPrice": 4000.0,
           "stopLoss": 3950.0, "takeProfit": 4100.0, "approvedAt": datetime.now(timezone.utc),
           "tradeId": None, "resultMessage": ""}
    doc.update(over)
    doc.setdefault("paramsHash", hash_params(USER, doc))
    return doc


class Env:
    def __init__(self, db, manager, calls, audits, redis):
        self.db, self.manager, self.calls, self.audits, self.redis = db, manager, calls, audits, redis
        self.broker = ScriptedBroker(FILLED)
        self.proc = ManualOrderProcessor(manager)

    def add(self, **over):
        doc = proposal_doc(**over)
        self.db.orderproposals.docs.append(doc)
        return doc

    def job(self, doc, **over):
        data = {"jobType": "MANUAL_ORDER", "proposalId": str(doc["_id"]), "userId": USER,
                "paramsHash": doc["paramsHash"]}
        data.update(over)
        return data

    def row(self, doc):
        return self.db.orderproposals.by_id(doc["_id"])


@pytest.fixture
def env(monkeypatch):
    db = FakeDB()
    calls = {"create_broker": 0}
    audits = []

    async def get_db():
        return db

    async def ok_validate(signal, user_id):
        return None

    class OkRisk:
        async def check(self, signal, user_id):
            return RiskCheckResult(True, "ok")

    async def audit(user_id, action, metadata, target_id=None):
        audits.append(action)

    class FakeRedis:
        def __init__(self):
            self.keys = {}

        async def set(self, k, v, nx=False, ex=None):
            if nx and k in self.keys:
                return None
            self.keys[k] = v
            return True

        async def eval(self, script, n, key, token):
            self.keys.pop(key, None)

    redis = FakeRedis()
    monkeypatch.setattr(om, "get_db", get_db)
    monkeypatch.setattr(om, "validate_signal", ok_validate)
    monkeypatch.setattr(om, "write_audit", audit)
    monkeypatch.setattr(om, "get_redis", lambda: redis)
    monkeypatch.setattr(om, "get_scrip_master", lambda: None)
    real_poll = om.poll_order

    async def fast_poll(broker, order_id, **kw):
        return await real_poll(broker, order_id, interval=0, max_attempts=2)

    monkeypatch.setattr(om, "poll_order", fast_poll)
    manager = om.OrderManager()
    manager.risk_manager = OkRisk()

    e = Env(db, manager, calls, audits, redis)

    async def create_broker(user_id, credentials):
        calls["create_broker"] += 1
        return e.broker

    async def load_credentials(user_id):
        return {"user": "x"}

    monkeypatch.setattr(mo, "get_db", get_db)
    monkeypatch.setattr(mo, "write_audit", audit)
    monkeypatch.setattr(mo, "create_broker", create_broker)
    monkeypatch.setattr(mo, "load_user_credentials", load_credentials)
    monkeypatch.setattr(mo.settings, "manual_orders_enabled", True)
    monkeypatch.setattr(mo.settings, "manual_order_max_age_seconds", 300)
    return e


# ---- the fingerprint must be the same in the backend and here

def test_the_fingerprint_matches_the_backend_for_fixed_orders():
    a = {"symbol": "TCS", "side": "BUY", "qty": 5, "orderType": "LIMIT", "productType": "MIS",
         "exchange": "NSE", "limitPrice": 4000, "stopLoss": 3950, "takeProfit": 4100}
    b = {"symbol": "M&M", "side": "SELL", "qty": 10, "orderType": "LIMIT", "productType": "MIS",
         "exchange": "NSE", "limitPrice": 3999.95, "stopLoss": 4050.5, "takeProfit": 3900.05}
    # These two values were produced by the backend code (Node, JSON.stringify + sha256).
    assert hash_params("507f1f77bcf86cd799439011", a) == "0fe58948d7006eb2ca8c811da5ccffa6d9952f6904d81af34747a8725d1e9958"
    assert hash_params("507f1f77bcf86cd799439011", b) == "2efaf2c1ba440e101fa734b9610b4a1d861b7416758dd90fa850d730bbe121ae"


def test_a_whole_number_stored_as_a_float_gives_the_same_fingerprint():
    base = {"symbol": "TCS", "side": "BUY", "qty": 5, "orderType": "LIMIT", "productType": "MIS",
            "exchange": "NSE", "limitPrice": 4000, "stopLoss": 3950, "takeProfit": 4100}
    as_floats = {**base, "limitPrice": 4000.0, "stopLoss": 3950.0, "takeProfit": 4100.0, "qty": 5.0}
    assert hash_params(USER, base) == hash_params(USER, as_floats)
    assert hash_params(USER, base) != hash_params(USER, {**base, "qty": 6})
    assert hash_params(USER, base) != hash_params(OTHER, base)


# ---- the order that is placed

async def test_an_approved_order_is_placed_exactly_as_approved(env):
    doc = env.add()
    out = await env.proc.process(env.job(doc))
    assert out["status"] == "done"

    entry = env.broker.placed[0]
    assert (entry["symbol"], entry["side"], entry["qty"], entry["price"]) == ("TCS", "BUY", 5, 4000.0)
    assert (entry["order_type"], entry["product_type"], entry["exchange"]) == ("LIMIT", "MIS", "NSE")
    stop = env.broker.placed[1]
    assert stop["kind"] == "sl" and stop["trigger_price"] == 3950.0

    trade = env.db.trades.docs[0]
    assert trade["strategyName"] == "manual" and trade["metadata"]["proposal_id"] == str(doc["_id"])
    # filled at 3999, but the exit levels stay what the user approved (no rebasing for manual orders)
    assert (trade["stopLoss"], trade["takeProfit"]) == (3950.0, 4100.0)

    row = env.row(doc)
    assert row["status"] == "DONE" and row["tradeId"] == trade["_id"]
    assert "filled at 3999" in row["resultMessage"]
    assert env.broker.closed
    assert "MANUAL_ORDER_DONE" in env.audits


# ---- at most once

async def test_a_second_job_for_the_same_proposal_places_nothing(env):
    doc = env.add()
    await env.proc.process(env.job(doc))
    again = await env.proc.process(env.job(doc))
    assert again["status"] == "skipped"
    assert len([p for p in env.broker.placed if p.get("kind") != "sl"]) == 1


async def test_two_jobs_at_the_same_moment_place_one_order(env):
    doc = env.add()
    results = await asyncio.gather(env.proc.process(env.job(doc)), env.proc.process(env.job(doc)))
    assert sorted(r["status"] for r in results) == ["done", "skipped"]
    assert len([p for p in env.broker.placed if p.get("kind") != "sl"]) == 1


@pytest.mark.parametrize("status", ["PENDING", "APPROVED", "EXECUTING", "DONE", "FAILED", "REJECTED", "EXPIRED"])
async def test_only_a_queued_proposal_is_ever_placed(env, status):
    doc = env.add(status=status)
    out = await env.proc.process(env.job(doc))
    assert out["status"] == "skipped"
    assert env.broker.placed == [] and env.calls["create_broker"] == 0
    assert env.row(doc)["status"] == status


async def test_a_job_that_names_another_user_places_nothing(env):
    doc = env.add()
    out = await env.proc.process(env.job(doc, userId=OTHER))
    assert out["status"] == "skipped" and env.broker.placed == []
    assert env.row(doc)["status"] == "QUEUED"


async def test_a_job_with_ids_that_are_not_ids_is_ignored(env):
    for bad in ({}, {"proposalId": "x", "userId": USER}, {"proposalId": str(ObjectId()), "userId": "nope"}):
        assert (await env.proc.process(bad))["status"] == "skipped"
    assert env.calls["create_broker"] == 0


# ---- refusals: nothing is sent to the broker

async def refused(env, doc, text, job=None):
    out = await env.proc.process(job or env.job(doc))
    row = env.row(doc)
    assert out["status"] == "failed", out
    assert row["status"] == "FAILED" and text in row["resultMessage"]
    assert "Nothing was sent to the broker" in row["resultMessage"]
    assert env.broker.placed == [] and env.calls["create_broker"] == 0
    assert "MANUAL_ORDER_REFUSED" in env.audits


async def test_an_order_changed_after_approval_is_refused(env):
    doc = env.add()
    env.row(doc)["qty"] = 500  # someone edited the document
    await refused(env, doc, "fingerprint")


async def test_a_job_with_a_different_fingerprint_is_refused(env):
    doc = env.add()
    await refused(env, doc, "fingerprint", env.job(doc, paramsHash="0" * 64))


async def test_a_proposal_without_a_fingerprint_is_refused(env):
    doc = env.add(paramsHash="")
    await refused(env, doc, "fingerprint")


async def test_it_is_switched_off_even_for_a_job_already_queued(env, monkeypatch):
    doc = env.add()
    monkeypatch.setattr(mo.settings, "manual_orders_enabled", False)
    await refused(env, doc, "switched off")


async def test_an_old_approval_is_refused(env):
    doc = env.add(approvedAt=datetime.now(timezone.utc) - timedelta(minutes=10))
    await refused(env, doc, "too old")


async def test_a_proposal_that_was_never_approved_is_refused(env):
    doc = env.add(approvedAt=None)
    await refused(env, doc, "no approval time")


async def test_missing_credentials_are_refused(env, monkeypatch):
    doc = env.add()

    async def none(user_id):
        raise KotakAuthError("No credentials")

    monkeypatch.setattr(mo, "load_user_credentials", none)
    await refused(env, doc, "credentials are not available")


async def test_a_broker_login_failure_is_refused(env, monkeypatch):
    doc = env.add()

    async def deny(user_id, credentials):
        raise KotakAuthError("No active Kotak session")

    monkeypatch.setattr(mo, "create_broker", deny)
    out = await env.proc.process(env.job(doc))
    row = env.row(doc)
    assert out["status"] == "failed" and row["status"] == "FAILED"
    assert "Could not log in" in row["resultMessage"] and env.broker.placed == []


# ---- what the normal order checks say

async def test_a_block_from_the_order_checks_is_reported_and_nothing_is_placed(env, monkeypatch):
    doc = env.add()

    async def deny(signal, user_id):
        raise ValidationError("Auto-trading is disabled for this user")

    monkeypatch.setattr(om, "validate_signal", deny)
    out = await env.proc.process(env.job(doc))
    row = env.row(doc)
    assert out["status"] == "failed" and out["stage"] == "validation"
    assert row["status"] == "FAILED" and "Auto-trading is disabled" in row["resultMessage"]
    assert env.broker.placed == [] and env.db.trades.docs == [] and row["tradeId"] is None
    assert env.broker.closed


async def test_an_uncertain_order_tells_the_user_to_check_the_broker_and_links_the_trade(env):
    doc = env.add()

    class Unsure(ScriptedBroker):
        async def place_order(self, **kw):
            raise KotakOrderUncertainError("timeout after send")

    env.broker = Unsure()
    out = await env.proc.process(env.job(doc))
    row = env.row(doc)
    assert out["stage"] == "uncertain"
    assert row["status"] == "FAILED" and "Check your broker app" in row["resultMessage"]
    assert row["tradeId"] == env.db.trades.docs[0]["_id"]
    assert env.db.trades.docs[0]["status"] == "NEEDS_REVIEW"


async def test_it_never_raises_even_when_something_breaks_after_the_claim(env):
    doc = env.add()

    class Boom:
        async def execute(self, **kw):
            raise RuntimeError("database went away")

    proc = ManualOrderProcessor(Boom())
    out = await proc.process(env.job(doc))
    row = env.row(doc)
    assert out["status"] == "failed"
    assert row["status"] == "FAILED" and "Check your broker app" in row["resultMessage"]
    assert env.broker.closed


async def test_the_per_user_order_lock_is_released_afterwards(env):
    doc = env.add()
    await env.proc.process(env.job(doc))
    assert env.redis.keys == {}


# ---- the worker is wired to the new queue

async def test_the_worker_listens_on_the_manual_queue_and_hands_jobs_to_the_processor(monkeypatch):
    created = []

    class FakeBull:
        def __init__(self, name, handler, opts):
            self.name, self.handler, self.opts, self.closed = name, handler, opts, False
            created.append(self)

        async def close(self):
            self.closed = True

    monkeypatch.setattr(qw, "Worker", FakeBull)
    worker = qw.StrategyWorker()

    class Proc:
        async def process(self, data):
            return {"seen": data}

    worker.manual_orders = Proc()
    task = asyncio.create_task(worker.start())
    await asyncio.sleep(0)
    names = {w.name: w for w in created}
    assert set(names) == {"strategy-runner", "manual-orders"}
    assert names["manual-orders"].opts["concurrency"] == 1

    class Job:
        id = "j1"
        data = {"proposalId": "p"}

    assert await names["manual-orders"].handler(Job(), "tok") == {"seen": {"proposalId": "p"}}
    await worker.stop()
    await task
    assert all(w.closed for w in created)