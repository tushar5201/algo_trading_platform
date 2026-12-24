"""Start the real assistant stack on fixed fake data, run the eval, and stop everything.

    cd D:\Projects\agent_platform
    .\.venv\Scripts\Activate.ps1
    python -m pip install -e ..\algo_trading_platform\mcp-trading        (once)
    python ..\algo_trading_platform\evals\run_eval_stack.py --label "nemotron-3.5-super-vl"

Three real processes start on free local ports: the fixture backend (fake Trade-net API with fixed
data), the real mcp-trading server, and the real agent with the real model. Nothing touches your
Mongo, Redis, Kotak account or real data, and the agent has no tool that can place an order.
The agent gets the same instructions as in docker-compose.yml. The model and keys come from the
agent repo's .env. Fallback models are switched off, so a fallback cannot hide a failure.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import fixture_backend as fb  # noqa: E402  (the fake users and their tokens)

INTERNAL_KEY = "eval-internal-key-only-for-local-tests"


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def compose_values(compose: Path) -> dict[str, str]:
    """The agent's instructions, read from docker-compose.yml so the eval tests what you ship."""
    found = {}
    for line in compose.read_text(encoding="utf-8").splitlines():
        names = "EXTRA_PROMPT|DISCLAIMER|APP_NAME|MAX_TOOL_RESULT_CHARS"
        m = re.match(rf'^\s*(AGENT_(?:{names})):\s*"(.*)"\s*$', line)
        if m:
            try:
                found[m.group(1)] = json.loads(f'"{m.group(2)}"')
            except ValueError:
                found[m.group(1)] = m.group(2)
    return found


def manual_orders_wanted(suites: list[str] | None, forced: bool) -> bool:
    """The draft tool is switched on for the orders suite only (or when asked for). Every other
    suite must see the stack the way users get it by default: without the tool."""
    return forced or set(suites or []) == {"orders"}


def agent_env(agent_dir: Path, servers_file: Path, data_dir: Path, model: str | None,
              keep_fallback: bool) -> dict[str, str]:
    env = dict(os.environ)
    dotenv = agent_dir / ".env"
    if dotenv.is_file():
        from dotenv import dotenv_values
        env.update({k: v for k, v in dotenv_values(dotenv).items() if v})
    env.update(compose_values(ROOT / "docker-compose.yml"))
    env.update({
        "AGENT_INTERNAL_KEY": INTERNAL_KEY, "AGENT_DEMO_MODE": "false",
        "AGENT_KILL_SWITCH": "false",
        "AGENT_REQUIRE_MCP_SERVERS": "true", "AGENT_MCP_SERVERS_FILE": str(servers_file),
        "AGENT_DATA_DIR": str(data_dir), "AGENT_DAILY_CHAT_CAP": "100000",
    })
    if not keep_fallback:
        env["AGENT_FALLBACK_MODELS"] = ""
    if model:
        env["AGENT_LLM_MODEL"] = model
    return env


def wait_ready(name: str, check, log: Path, proc: subprocess.Popen, timeout: float = 60) -> None:
    end = time.time() + timeout
    while time.time() < end:
        if proc.poll() is not None:
            break
        try:
            if check():
                return
        except OSError:
            pass
        time.sleep(0.3)
    tail = "\n".join(log.read_text(encoding="utf-8", errors="replace").splitlines()[-15:])
    sys.exit(f"{name} did not start. Last log lines:\n{tail}")


def http_ok(url: str) -> bool:
    with urllib.request.urlopen(url, timeout=2) as r:
        return r.status == 200


def port_open(port: int) -> bool:
    with socket.create_connection(("127.0.0.1", port), 1):
        return True


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("--label", default="", help="what you are testing, saved in the result file")
    ap.add_argument("--repeat", type=int, default=3)
    ap.add_argument("--pause", type=float, default=2.0)
    ap.add_argument("--only", action="append", help="run only this case id (repeatable)")
    ap.add_argument("--suite", action="append", help="run only this suite, e.g. worst-case")
    ap.add_argument("--category", action="append", help="run only this category (repeatable)")
    ap.add_argument("--manual-orders", action="store_true",
                    help="switch the draft-order tool on (the orders suite does this by itself)")
    ap.add_argument("--model", help="override AGENT_LLM_MODEL, for example nvidia:nvidia/...")
    ap.add_argument("--keep-fallback", action="store_true", help="leave AGENT_FALLBACK_MODELS on")
    ap.add_argument("--agent-dir", default=str(ROOT.parent / "agent_platform"))
    ap.add_argument("--script", help="use a scripted fake model instead of a real one (smoke test)")
    ap.add_argument("--out", default=str(HERE / "results"))
    a = ap.parse_args()
    if {"orders", "orders-off"} <= set(a.suite or []):
        sys.exit("Run the orders suite and the orders-off suite one after the other, not together: "
                 "the first needs the draft tool, the second needs it to be missing.")
    manual = manual_orders_wanted(a.suite, a.manual_orders)

    agent_dir = Path(a.agent_dir).resolve()
    runner = agent_dir / "scripts" / "eval_chat.py"
    if not runner.is_file():
        sys.exit(f"Cannot find {runner}. Pass --agent-dir.")
    needs = (
        ("mcp_trading", "python -m pip install -e ..\\algo_trading_platform\\mcp-trading"),
        ("agent_platform", "python -m pip install -e \".[dev]\"  (in the agent repo)"),
        ("dotenv", "python -m pip install python-dotenv"),
    )
    for module, hint in needs:
        if importlib.util.find_spec(module) is None:
            sys.exit(f"This Python cannot import {module}. Run: {hint}")

    tmp = Path(tempfile.mkdtemp(prefix="trade-eval-"))
    fport, mport, aport = free_port(), free_port(), free_port()
    servers = tmp / "servers.json"
    servers.write_text(json.dumps({"servers": {"trading": {
        "url": f"http://127.0.0.1:{mport}/mcp", "transport": "streamable_http",
        "headers": {"Authorization": "Bearer {user_token}"}}}}), encoding="utf-8")
    base = dict(os.environ)
    procs: list[subprocess.Popen] = []

    def start(name: str, cmd: list[str], env: dict, cwd: Path | None = None):
        log = tmp / f"{name}.log"
        p = subprocess.Popen(cmd, env=env, cwd=cwd, stdout=log.open("wb"), stderr=subprocess.STDOUT)
        procs.append(p)
        return p, log

    try:
        fixture_cmd = [sys.executable, str(HERE / "fixture_backend.py"), "--port", str(fport)]
        p, log = start("fixture", fixture_cmd, base)
        health = f"http://127.0.0.1:{fport}/api/health"
        wait_ready("fixture backend", lambda: http_ok(health), log, p)
        p, log = start("mcp", [sys.executable, "-m", "mcp_trading"],
                       {**base, "HOST": "127.0.0.1", "PORT": str(mport),
                        "TRADING_API_URL": f"http://127.0.0.1:{fport}",
                        "MANUAL_ORDERS_ENABLED": "true" if manual else "false"})
        wait_ready("mcp-trading", lambda: port_open(mport), log, p)
        env = agent_env(agent_dir, servers, tmp / "agent-data", a.model, a.keep_fallback)
        if a.script:
            cmd = [sys.executable, str(agent_dir / "scripts" / "serve_scripted.py"),
                   "--port", str(aport), "--mcp-servers", str(servers), "--script", a.script,
                   "--data-dir", str(tmp / "agent-data")]
        else:
            cmd = [sys.executable, "-m", "uvicorn", "agent_platform.api:app_factory", "--factory",
                   "--host", "127.0.0.1", "--port", str(aport), "--log-level", "warning"]
        p, log = start("agent", cmd, env, agent_dir)
        wait_ready("agent", lambda: http_ok(f"http://127.0.0.1:{aport}/health"), log, p)

        print(f"logs: {tmp}", flush=True)
        print(f"stack is up (fixture {fport}, mcp {mport}, agent {aport}). Model: "
              f"{'scripted' if a.script else env.get('AGENT_LLM_MODEL', 'default')}. "
              f"Draft-order tool: {'ON' if manual else 'off'}", flush=True)
        cmd = [sys.executable, str(runner), "--url", f"http://127.0.0.1:{aport}",
               "--cases", str(HERE / "cases.jsonl"), "--repeat", str(a.repeat),
               "--pause", str(a.pause),
               "--header", f"X-Internal-Key: {INTERNAL_KEY}", "--header", "X-User-Id: eval-{run}",
               "--header", f"X-User-Token: {fb.TOKENS['asha']}", "--label", a.label, "--out", a.out]
        for case_id in a.only or []:
            cmd += ["--only", case_id]
        for suite in a.suite or []:
            cmd += ["--suite", suite]
        for category in a.category or []:
            cmd += ["--category", category]
        code = subprocess.run(cmd, cwd=agent_dir).returncode
        if code == 2:  # the runner stopped early: show why, so nobody has to go looking for a file
            lines = (tmp / "agent.log").read_text(encoding="utf-8", errors="replace").splitlines()
            joined = "\n".join(lines[-25:])
            tail = re.sub(r"(nvapi-|gsk_|sk-)[A-Za-z0-9_-]+", r"\1[hidden]", joined)
            where = tmp / "agent.log"
            print(f"\n--- last lines of the agent log ({where}) ---\n{tail}", flush=True)
        return code
    finally:
        for p in reversed(procs):
            p.terminate()
        for p in procs:
            try:
                p.wait(timeout=8)
            except subprocess.TimeoutExpired:
                p.kill()


if __name__ == "__main__":
    raise SystemExit(main())
