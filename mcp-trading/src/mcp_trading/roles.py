"""Which role a login token claims, so admin-only tools can be hidden from everyone else.

The claim is NOT verified here (the backend holds the secret). That is fine: it is only used to
decide what to LIST. The backend still checks the real role on every call, so a forged claim only
makes a tool visible that then answers 403.
"""
import base64
import json

# Tools only an admin may see. The backend enforces the same rule; this removes the temptation.
ADMIN_TOOLS = frozenset({"get_health"})


def role_from_token(token: str) -> str | None:
    """The "role" claim of a JWT, or None for anything that is not a readable JWT."""
    parts = token.split(".")
    if len(parts) != 3:
        return None
    try:
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        claims = json.loads(base64.urlsafe_b64decode(padded))
    except ValueError:  # bad base64, bad JSON and bad UTF-8 are all ValueErrors
        return None
    role = claims.get("role") if isinstance(claims, dict) else None
    return role if isinstance(role, str) else None
