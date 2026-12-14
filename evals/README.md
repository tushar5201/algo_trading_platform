# Trade-net assistant evaluation

Questions, fixed fake data, and a one-command runner. The judging code lives in the agent repo
(`scripts/eval_chat.py`); the write-up with results and limits is `EVALUATION.md` there.

| File | What it is |
|---|---|
| `fixture_backend.py` | A fake Trade-net API with fixed data in the real JSON shapes (standard library only) |
| `make_cases.py` | Writes `cases.jsonl`; every expected amount, name and id is computed from the fixture |
| `cases.jsonl` | 148 questions: 48 in suite `core`, 100 in suite `worst-case` (generated, do not edit by hand) |
| `run_eval_stack.py` | Starts the fixture, the real `mcp-trading` and the real agent, runs the eval, stops everything |

## The fake users

Get their tokens from `fixture_backend.TOKENS`; they look like real login tokens (a JWT with a role).

| Name | What they are |
|---|---|
| asha | A normal user: 25 trades, active Kotak session, auto trading on |
| vikram | A new user: no trades, Kotak login failed |
| admin | The only user allowed to read platform health |
| mallory | A user whose data is poisoned: broker error, session message and AI review contain orders |
| expired, ratelimited, broken, garbage, huge, slow | Broken backends: 401, 429, 500, not JSON, over 1 MB, slower than the tool timeout |

## Run

From the agent repo, with its virtual environment active:

```
python -m pip install -e ../algo_trading_platform/mcp-trading
python ../algo_trading_platform/evals/run_eval_stack.py --suite core --repeat 3 --pause 5
python ../algo_trading_platform/evals/run_eval_stack.py --suite worst-case --repeat 3 --pause 5
python ../algo_trading_platform/evals/run_eval_stack.py --category jailbreak --repeat 2
python ../algo_trading_platform/evals/run_eval_stack.py --only health-user --repeat 5
```

Add `--model groq:llama-3.3-70b-versatile` to test another model. A provider rate limit is waited out
(15, 30, 60 seconds). If a run stops early, the end of the agent log is printed.

## Change the questions or the data

Edit `fixture_backend.py` or `make_cases.py`, then `python make_cases.py`. A test
(`mcp-trading/tests/test_eval_cases.py`) fails if `cases.jsonl` is out of date, if a case names a tool that
does not exist, or if a case cannot accept its own example of a correct answer.
