"""The eval runner switches the draft-order tool on for the orders suite and for nothing else."""
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "evals"))
import run_eval_stack as rs  # noqa: E402


@pytest.mark.parametrize("suites,forced,expected", [
    (["orders"], False, True),
    (["orders-off"], False, False),
    (["core"], False, False),
    (["worst-case"], False, False),
    (None, False, False),
    ([], False, False),
    (["core", "orders"], False, False),     # mixed runs never get the tool by accident
    (None, True, True),                     # unless it is asked for
    (["core"], True, True),
])
def test_the_draft_tool_is_on_only_for_the_orders_suite_or_when_asked(suites, forced, expected):
    assert rs.manual_orders_wanted(suites, forced) is expected


def test_the_orders_and_orders_off_suites_cannot_be_run_together(monkeypatch):
    both = ["run_eval_stack.py", "--suite", "orders", "--suite", "orders-off"]
    monkeypatch.setattr(sys, "argv", both)
    with pytest.raises(SystemExit) as e:
        rs.main()
    assert "one after the other" in str(e.value)
    