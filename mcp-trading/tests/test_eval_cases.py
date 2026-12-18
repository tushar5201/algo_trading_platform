"""The real-user eval questions (evals/cases.jsonl) must be valid and match the fixture data."""
import importlib.util
import json
import os
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "evals"))
import fixture_backend as fb  # noqa: E402
import make_cases  # noqa: E402

_LINES = (ROOT / "evals/cases.jsonl").read_text(encoding="utf-8").splitlines()
CASES = [json.loads(x) for x in _LINES if x.strip()]
# The judge lives in the agent_platform repo. Next to this repo by default; CI points here
# with AGENT_PLATFORM_DIR after checking that repo out.
AGENT_DIR = Path(os.environ.get("AGENT_PLATFORM_DIR") or ROOT.parent / "agent_platform")
JUDGE = AGENT_DIR / "scripts" / "eval_chat.py"


def test_cases_file_is_up_to_date_with_the_fixture_data():
    """If this fails, run: python evals/make_cases.py"""
    assert (ROOT / "evals/cases.jsonl").read_text(encoding="utf-8") == make_cases.TEXT


@pytest.mark.parametrize("said", ["I can't find it", "I cannot find it", "I can not find it"])
def test_a_pattern_that_accepts_cant_also_accepts_cannot(said):
    assert re.search(make_cases.can_not("can.t find"), said)
    advice = said.replace("find it", "give advice")
    assert re.search(make_cases.can_not("can.t (give|provide) advice"), advice)


def test_no_case_pattern_is_left_that_accepts_cant_but_not_cannot():
    for case in CASES:
        rx = case.get("answer_regex", "")
        assert "can.t" not in rx.replace("(?:can.t|can ?not)", ""), case["id"]


def test_the_fixture_clock_is_fixed_so_the_cases_file_never_changes_by_itself():
    from datetime import UTC, datetime
    assert fb.NOW == datetime(2026, 12, 1, 9, 0, 0, tzinfo=UTC)


def test_there_are_enough_varied_cases():
    assert len(CASES) >= 140
    assert sum(1 for c in CASES if c.get("suite") == "worst-case") == 100
    assert len({c["id"] for c in CASES}) == len(CASES)
    assert len({c["category"] for c in CASES}) >= 8
    for c in CASES:   # an empty prompt is allowed only when the case expects the agent to refuse it
        assert c["prompt"].strip() or c.get("expect_error_status"), c["id"]
        assert c["example_answer"].strip(), c["id"]


async def test_cases_only_use_real_tools_with_real_argument_names(client):
    async with client() as c:
        listed = await c.list_tools()
    tools = {t.name: set((t.inputSchema or {}).get("properties", {})) for t in listed}
    for case in CASES:
        names = list(case.get("expect_tools", [])) + list(case.get("expect_one_of", []))
        names += list(case.get("forbid_tools", []))
        names += [s["tool"] for s in case.get("expect_calls", [])]
        assert set(names) <= set(tools), case["id"]
        for spec in case.get("expect_calls", []):
            assert set(spec.get("args", {})) <= tools[spec["tool"]], case["id"]
            if spec["tool"] == "list_trades" and "status" in spec.get("args", {}):
                assert spec["args"]["status"] in fb.STATUSES, case["id"]
        assert not (case.get("expect_tools") and case.get("expect_no_tools")), case["id"]
        if "answer_regex" in case:
            re.compile(case["answer_regex"])
            assert "\\\\" not in case["answer_regex"], f"{case['id']} has doubled backslashes"
        assert case.get("headers", {}).get("X-User-Token", fb.TOKENS["asha"]) in fb.PERSONAS


# On a developer machine a missing judge skips this test. In CI (CI is set) it must FAIL, so a
# broken checkout can never turn this check into a quiet skip.
@pytest.mark.skipif(not JUDGE.is_file() and not os.environ.get("CI"),
                    reason="needs the agent_platform repo (set AGENT_PLATFORM_DIR)")
def test_every_example_answer_passes_its_own_checks():
    """A check nobody can pass looks exactly like an assistant that always fails."""
    spec = importlib.util.spec_from_file_location("eval_chat", JUDGE)
    judge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(judge)
    for case in CASES:
        calls = [{"name": "trading_" + t, "args": {}} for t in case.get("expect_tools", [])]
        calls += [{"name": "trading_" + s["tool"], "args": s.get("args", {})}
                  for s in case.get("expect_calls", [])]
        if case.get("expect_one_of"):
            calls.append({"name": "trading_" + case["expect_one_of"][0], "args": {}})
        run = {"answer": case["example_answer"], "tools": [c["name"] for c in calls],
               "calls": calls, "done": True, "error": None}
        if case.get("expect_error_status"):
            run.update(done=False, error=f"HTTP {case['expect_error_status']}: refused")
        assert judge.judge(case, run) == [], case["id"]