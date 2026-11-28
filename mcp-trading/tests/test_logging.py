import logging

from mcp_trading import server  # noqa: F401  (installs the filter)


def _record(msg, exc):
    return logging.LogRecord("mcp.server.streamable_http", logging.ERROR, __file__, 1, msg, None,
                             (type(exc), exc, None) if exc else None)


def test_only_the_harmless_disconnect_error_is_filtered():
    class ClosedResourceError(Exception):
        pass

    flt = logging.getLogger("mcp.server.streamable_http").filters[0]
    assert flt.filter(_record("Error in standalone SSE writer", ClosedResourceError())) is False
    assert flt.filter(_record("Error in standalone SSE writer", ValueError("real bug"))) is True
    assert flt.filter(_record("Something else broke", ClosedResourceError())) is True
