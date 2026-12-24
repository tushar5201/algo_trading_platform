"""Which secrets from the shared root .env reach which service (docker-compose.yml)."""
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
SERVICES = yaml.safe_load((ROOT / "docker-compose.yml").read_text(encoding="utf-8"))["services"]

CORE_SECRETS = {"JWT_SECRET", "AES_SECRET_KEY", "MONGO_URI"}


def env_of(name: str) -> dict:
    env = SERVICES[name].get("environment") or {}
    assert isinstance(env, dict), f"{name}: environment must be a mapping so blanks are explicit"
    return env


def test_the_agent_gets_an_allowlist_never_the_shared_env_file():
    agent = SERVICES["agent"]
    assert "env_file" not in agent
    assert not CORE_SECRETS & set(env_of("agent"))


def test_mcp_trading_gets_no_env_file_and_no_core_secrets():
    svc = SERVICES["mcp-trading"]
    assert "env_file" not in svc
    assert not CORE_SECRETS & set(env_of("mcp-trading"))


def test_python_engine_never_receives_the_agent_key_or_chat_model_settings():
    env = env_of("python-engine")
    for name in ("AGENT_INTERNAL_KEY", "AGENT_URL", "AGENT_LLM_MODEL", "AGENT_FALLBACK_MODELS",
                 "NVIDIA_API_KEY"):
        assert env.get(name) == "", f"python-engine must blank {name}"


def test_python_engine_still_gets_its_own_groq_settings():
    # It calls Groq itself (AI review). Blanking these would silently break that.
    env = env_of("python-engine")
    assert "GROQ_API_KEY" not in env and "GROQ_MODEL" not in env
    assert SERVICES["python-engine"]["env_file"] == ".env"


def test_backend_keeps_what_it_needs_and_drops_model_keys():
    env = env_of("backend")
    for name in ("NVIDIA_API_KEY", "GROQ_API_KEY", "AGENT_LLM_MODEL", "AGENT_FALLBACK_MODELS"):
        assert env.get(name) == "", f"backend must blank {name}"
    assert "AGENT_URL" not in env and "AGENT_INTERNAL_KEY" not in env


def test_the_agent_kill_switch_is_wired_from_the_shared_env_to_the_agent():
    # Without this line, AGENT_KILL_SWITCH=true in .env would do nothing: the agent has no env_file.
    assert "AGENT_KILL_SWITCH" in env_of("agent")


def test_manual_orders_switch_reaches_the_tool_server_and_is_off_by_default():
    # mcp-trading lists propose_order only while this is "true". The default must be false.
    assert env_of("mcp-trading")["MANUAL_ORDERS_ENABLED"] == "${MANUAL_ORDERS_ENABLED:-false}"


def test_the_agent_is_told_the_real_pages_of_the_app_and_not_to_invent_others():
    """The prompt must name exactly the pages the sidebar has, so it never sends users to a screen
    that does not exist (it once invented an "order placement screen")."""
    layout = (ROOT / "frontend/src/components/Layout.tsx").read_text(encoding="utf-8")
    labels = set(re.findall(r"label:\s*'([^']+)'", layout))
    assert {"Dashboard", "Trades", "Credentials", "Assistant", "Users", "Strategies"} <= labels
    low = " ".join(env_of("agent")["AGENT_EXTRA_PROMPT"].split())
    for label in labels:
        assert label in low, f"the prompt does not mention the {label} page"
    assert "there is no screen for placing, changing or cancelling an order" in low.lower()
    assert "never describe a page, button or steps that are not in this list" in low.lower()
    assert "point to the relevant page" not in low.lower()   # the old line that let it invent pages


def test_the_agent_is_told_it_can_only_draft_orders_never_place_them():
    prompt = env_of("agent")["AGENT_EXTRA_PROMPT"]
    low = " ".join(prompt.lower().split())
    assert "never place, change or cancel an order yourself" in low
    assert "propose_order" in low and "never say the order was placed" in low
    assert "never guess" in low and "approval card" in low
    # a draft is always a new order, never a way to close a position
    assert "a draft is always a new order" in low
    assert "closes, reduces or cancels an existing trade" in low
    assert "never offer a draft as a way to close" in low