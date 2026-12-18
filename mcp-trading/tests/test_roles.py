"""Admin tools are hidden from everyone who is not an admin."""
import httpx
import pytest
from conftest import TOKEN, USER_TOKEN, make_jwt
from fastmcp.exceptions import ToolError

from mcp_trading.roles import ADMIN_TOOLS, role_from_token


@pytest.mark.parametrize("claims,role", [
    ({"userId": "u1", "role": "admin"}, "admin"), ({"userId": "u1", "role": "user"}, "user"),
    ({"userId": "u1"}, None), ({"role": 5}, None), ({"role": ["admin"]}, None)])
def test_the_role_comes_from_the_token_claim(claims, role):
    assert role_from_token(make_jwt(**claims)) == role


@pytest.mark.parametrize("token", ["", "garbage", "a.b", "a.b.c.d", "a.!!!.c", "a.e30.c.x"])
def test_anything_that_is_not_a_readable_token_has_no_role(token):
    assert role_from_token(token) is None


def test_a_payload_that_is_not_an_object_has_no_role():
    import base64
    payload = base64.urlsafe_b64encode(b'["admin"]').rstrip(b"=").decode()
    assert role_from_token(f"h.{payload}.s") is None


async def names(client, token):
    async with client(token) as c:
        return {t.name for t in await c.list_tools()}


async def test_an_admin_is_offered_the_admin_tools(client):
    assert ADMIN_TOOLS <= await names(client, TOKEN)


@pytest.mark.parametrize("who", [USER_TOKEN, make_jwt(userId="u3"), "not-a-jwt", None])
async def test_everyone_else_is_not_offered_them(client, who):
    shown = await names(client, who)
    assert not (ADMIN_TOOLS & shown)
    assert {"get_pnl_summary", "list_trades", "get_trade"} <= shown   # normal tools unaffected


async def test_calling_an_admin_tool_by_name_is_still_refused_for_a_user(client, fake):
    async with client(USER_TOKEN) as c:
        with pytest.raises(ToolError, match="Not allowed for your role"):
            await c.call_tool("get_health", {})
    assert not fake.requests                                          # backend never asked


async def test_a_forged_admin_claim_only_shows_the_tool_the_backend_still_says_no(client, fake):
    fake.override = lambda request: httpx.Response(403, json={"success": False, "message": "no"})
    forged = make_jwt(userId="u9", role="admin")      # the claim says admin, the backend knows
    async with client(forged) as c:
        with pytest.raises(ToolError, match="Not allowed for your role"):
            await c.call_tool("get_health", {})
    assert [r.url.path for r in fake.requests] == ["/api/admin/health"]  # the backend decided
