import os
from .server import mcp

if __name__ == "__main__":
    mcp.run(transport="http", host=os.getenv("HOST", "127.0.0.1"), port=int(os.getenv("PORT", "8002")))
