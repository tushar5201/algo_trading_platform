/**
 * End-to-end test of the whole chat path, across three real processes:
 *   real Fastify app (this process)  ->  real agent-platform API (Python)  ->  real mcp-trading (Python)
 *   -> back into the real Fastify app, as the logged-in user.
 * Only MongoDB, Redis and the LLM are fake (the "model" follows a fixed script).
 *
 * Skipped unless E2E_STACK=1. Needs three environment variables:
 *   E2E_PYTHON     a python that has agent-platform AND mcp-trading installed (pip install -e .)
 *   E2E_AGENT_DIR  the agent-platform folder (for scripts/serve_scripted.py)
 *   E2E_STACK=1
 */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";

jest.mock("../config/redis", () => ({
    redis: {
        eval: jest.fn(async () => [1, 60]),
        decr: jest.fn(), del: jest.fn(), get: jest.fn(async () => null), set: jest.fn(), setex: jest.fn(),
        ttl: jest.fn(async () => -2), ping: jest.fn(), options: { host: "localhost", port: 6379 },
    },
}));
jest.mock("../queues", () => ({
    strategyQueue: { add: jest.fn() }, tradeQueue: {}, aiAnalysisQueue: { add: jest.fn() },
}));
jest.mock("../models/User", () => ({
    User: Object.assign(jest.fn(), { findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), countDocuments: jest.fn() }),
}));
jest.mock("../models/Trade", () => ({
    Trade: { find: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn(), findOne: jest.fn() },
    TRADE_STATUSES: ["PENDING", "EXECUTED", "EXIT_PENDING", "CLOSED", "FAILED", "CANCELED", "NEEDS_REVIEW"],
}));
jest.mock("../models/KillSwitch", () => ({ KillSwitch: { findOne: jest.fn(), findOneAndUpdate: jest.fn() } }));
jest.mock("../models/Strategy", () => ({ Strategy: { find: jest.fn() } }));
jest.mock("../services/audit.service", () => ({ writeAuditLog: jest.fn(async () => undefined) }));

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { env } from "../config/env";
import { Trade } from "../models/Trade";
import { User } from "../models/User";
import { signToken } from "../services/auth.service";

const enabled = process.env.E2E_STACK === "1";
const suite = enabled ? describe : describe.skip;
jest.setTimeout(90_000);

type Fn = jest.Mock<(...a: any[]) => any>;
const U = User as unknown as Record<string, Fn>;
const T = Trade as unknown as Record<string, Fn>;

const ALICE = "507f1f77bcf86cd799439011";
const BOB = "507f1f77bcf86cd799439022";
const KEY = "e2e-internal-key-".padEnd(48, "k");
const aliceJwt = signToken({ _id: { toString: () => ALICE }, role: "user", email: "alice@example.com" } as any);
const bobJwt = signToken({ _id: { toString: () => BOB }, role: "user", email: "bob@example.com" } as any);

const TRADE_DOC = {
    _id: "64b0c0ffee0000000000abcd", userId: ALICE, strategyName: "ema", symbol: "RELIANCE", brokerSymbol: "RELIANCE-EQ",
    side: "BUY", orderId: "ORD-SECRET-1", slOrderId: "SL-SECRET-2", symbolToken: "2885", status: "CLOSED",
    qty: 10, price: 2500.5, exitPrice: 2550, pnl: 495, metadata: { internal: "do-not-leak" },
};
const USER_DOC = {
    _id: ALICE, name: "Alice Example", email: "alice@example.com", role: "user", status: "APPROVED",
    autoTrading: true, riskLimits: { maxDailyLoss: 50000, maxDailyTrades: 50 }, passwordHash: "HASH-SECRET",
};

const freePort = () => new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});
const waitFor = async (probe: () => Promise<boolean>, what: string, ms = 40_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        try { if (await probe()) return; } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`timed out waiting for ${what}`);
};
const parseSse = (text: string) => text.trim().split("\n\n").map((b) => {
    const [e, d] = b.split("\n");
    return { event: e.replace("event: ", ""), data: JSON.parse(d.replace("data: ", "")) };
});

suite("chat: real stack end to end", () => {
    let app: FastifyInstance;
    let base: string;
    const procs: ChildProcess[] = [];
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chat-e2e-"));
    const seenFile = path.join(tmp, "seen.jsonl");
    const logs: string[] = [];
    let dbFilter: { userId?: unknown } | undefined; // captured early: jest clears mock calls between tests

    const start = (cmd: string, args: string[], extraEnv: Record<string, string>) => {
        const p = spawn(cmd, args, { env: { ...process.env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] });
        p.stdout?.on("data", (d) => logs.push(String(d)));
        p.stderr?.on("data", (d) => logs.push(String(d)));
        procs.push(p);
        return p;
    };

    beforeAll(async () => {
        const py = process.env.E2E_PYTHON, agentDir = process.env.E2E_AGENT_DIR;
        if (!py || !agentDir) throw new Error("set E2E_PYTHON and E2E_AGENT_DIR (see the header of this file)");

        // fake MongoDB: auth lookup (.select) and getMe (plain await) share findById
        U.findById.mockImplementation(() => Object.assign(Promise.resolve(USER_DOC), {
            select: jest.fn(async () => ({ role: "user", status: "APPROVED", isActive: true, email: "x@y.z" })),
        }));
        T.aggregate
            .mockResolvedValueOnce([{ totalPnl: 500, totalTrades: 4, winTrades: 3, lossTrades: 1, avgPnl: 125, bestTrade: 400, worstTrade: -100 }])
            .mockResolvedValueOnce([{ _id: "ema", pnl: 500, trades: 4, winTrades: 3 }])
            .mockResolvedValueOnce([{ _id: "2026-01-02", pnl: 500, trades: 4 }]);
        T.countDocuments.mockResolvedValue(2);
        T.find.mockReturnValue({ sort: () => ({ skip: () => ({ limit: async () => [TRADE_DOC] }) }) });

        app = await buildApp();
        await app.listen({ port: 0, host: "127.0.0.1" });
        const backendPort = (app.server.address() as net.AddressInfo).port;

        const mcpPort = await freePort();
        start(py, ["-m", "mcp_trading"], { HOST: "127.0.0.1", PORT: String(mcpPort), TRADING_API_URL: `http://127.0.0.1:${backendPort}` });

        const servers = path.join(tmp, "servers.json");
        fs.writeFileSync(servers, JSON.stringify({ servers: { trading: {
            url: `http://127.0.0.1:${mcpPort}/mcp`, transport: "streamable_http",
            headers: { Authorization: "Bearer {user_token}" } } } }));
        const script = path.join(tmp, "script.json");
        fs.writeFileSync(script, JSON.stringify([
            { tool: "trading_get_pnl_summary" },
            { tool: "trading_list_trades", args: { limit: 2 } },
            { tool: "trading_get_risk_status" },
            { text: "All good." },
        ]));
        const agentPort = await freePort();
        start(py, [path.join(agentDir, "scripts", "serve_scripted.py"), "--port", String(agentPort), "--mcp-servers", servers,
            "--script", script, "--data-dir", path.join(tmp, "data"), "--seen", seenFile], { AGENT_INTERNAL_KEY: KEY });

        await waitFor(async () => (await fetch(`http://127.0.0.1:${agentPort}/health`)).ok, "agent /health");
        await waitFor(() => new Promise<boolean>((ok) => {
            const s = net.connect(mcpPort, "127.0.0.1", () => { s.destroy(); ok(true); });
            s.on("error", () => ok(false));
        }), "mcp-trading port");

        (env as any).AGENT_URL = `http://127.0.0.1:${agentPort}`;
        (env as any).AGENT_INTERNAL_KEY = KEY;
        (env as any).CHAT_ENABLED = true;
        base = `http://127.0.0.1:${backendPort}`;
    });

    afterAll(async () => {
        // On Windows a venv's python.exe is only a launcher: kill the whole process tree.
        procs.forEach((p) => {
            if (process.platform === "win32" && p.pid) spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"]);
            else p.kill();
        });
        app?.server.closeAllConnections();
        await app?.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    const chat = (jwt: string | null, message: string, conversationId: string) =>
        fetch(`${base}/api/chat`, {
            method: "POST",
            headers: { "content-type": "application/json", ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) },
            body: JSON.stringify({ message, conversationId }),
        });
    const seen = () => fs.readFileSync(seenFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

    it("answers a question by calling three real tools as the logged-in user", async () => {
        const res = await chat(aliceJwt, "How am I doing?", "e2e1");
        const body = await res.text();
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);

        const events = parseSse(body);
        const tools = events.filter((e) => e.event === "tool_start").map((e) => e.data.name);
        expect(tools).toEqual(["trading_get_pnl_summary", "trading_list_trades", "trading_get_risk_status"]);
        expect(events.filter((e) => e.event === "tool_end").every((e) => e.data.ok === true)).toBe(true);
        expect(events.find((e) => e.event === "token")?.data.text).toBe("All good.");
        expect(events.at(-1)?.event).toBe("done");
        expect(events.at(-1)?.data.disclaimer).toBeTruthy();
        dbFilter = T.find.mock.calls[0]?.[0];
    });

    it("the JWT's identity reached the database layer (backend -> agent -> MCP -> backend)", () => {
        expect(String(dbFilter?.userId)).toBe(ALICE);
    });

    it("the model saw real tool data, wrapped as untrusted, with no secrets, ids or PII", () => {
        const toolResults = seen().filter((m) => m.type === "tool").map((m) => m.content as string);
        expect(toolResults).toHaveLength(3);
        expect(toolResults.every((t) => t.includes('trust="untrusted"'))).toBe(true);
        const all = toolResults.join("\n");
        expect(all).toContain("500");                                   // real P&L number from the controller
        expect(all).toContain("RELIANCE");                              // real trade
        expect(all).toContain("50000");                                 // real risk limit
        for (const secret of ["ORD-SECRET", "SL-SECRET", "do-not-leak", "alice@example.com", "Alice Example", "HASH-SECRET", "symbolToken", aliceJwt]) {
            expect(all).not.toContain(secret);
        }
    });

    it("the JWT never appears in anything the model was shown", () => {
        expect(JSON.stringify(seen())).not.toContain(aliceJwt);
    });

    it("the conversation is stored and can be reloaded through the backend", async () => {
        const res = await fetch(`${base}/api/chat/e2e1/history`, { headers: { authorization: `Bearer ${aliceJwt}` } });
        expect(res.status).toBe(200);
        expect((await res.json()) as unknown).toEqual({ messages: [
            { role: "user", text: "How am I doing?" }, { role: "assistant", text: "All good." },
        ] });
    });

    it("another user cannot read that conversation even with the same id", async () => {
        const res = await fetch(`${base}/api/chat/e2e1/history`, { headers: { authorization: `Bearer ${bobJwt}` } });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ messages: [] });
    });

    it("lists the user's conversations (newest first, own only) and deletes them", async () => {
        const auth = (jwt: string) => ({ headers: { authorization: `Bearer ${jwt}` } });
        const list = async (jwt: string) =>
            ((await (await fetch(`${base}/api/chat/conversations`, auth(jwt))).json()) as { conversations: any[] }).conversations;

        const mine = await list(aliceJwt);
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({ id: "e2e1", title: "How am I doing?" });
        expect(typeof mine[0].updatedAt).toBe("number");
        expect(await list(bobJwt)).toEqual([]);                          // Bob sees nothing of Alice's
        expect((await fetch(`${base}/api/chat/conversations`)).status).toBe(401);

        const bobDelete = await fetch(`${base}/api/chat/e2e1`, { method: "DELETE", ...auth(bobJwt) });
        expect(await bobDelete.json()).toEqual({ deleted: false });      // not his chat
        expect(await list(aliceJwt)).toHaveLength(1);

        const del = await fetch(`${base}/api/chat/e2e1`, { method: "DELETE", ...auth(aliceJwt) });
        expect(await del.json()).toEqual({ deleted: true });
        expect(await list(aliceJwt)).toEqual([]);
        const hist = await fetch(`${base}/api/chat/e2e1/history`, auth(aliceJwt));
        expect(await hist.json()).toEqual({ messages: [] });
        expect((await fetch(`${base}/api/chat/bad.id`, { method: "DELETE", ...auth(aliceJwt) })).status).toBe(400);
    });

    it("rejects a request without a token, and a bad internal key never reaches the agent", async () => {
        expect((await chat(null, "hi", "e2e2")).status).toBe(401);
        (env as any).AGENT_INTERNAL_KEY = "wrong".padEnd(40, "x");
        const res = await chat(aliceJwt, "hi", "e2e3");
        (env as any).AGENT_INTERNAL_KEY = KEY;
        expect(res.status).toBe(502);                                   // agent refused the key, backend hides the detail
        expect(((await res.json()) as { message: string }).message).toBe("Chat service is misconfigured.");
    });
});
