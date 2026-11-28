import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("../../config/redis", () => ({
    redis: {
        eval: jest.fn(async () => [1, 60]),
        decr: jest.fn(), del: jest.fn(), get: jest.fn(async () => null), setex: jest.fn(), ping: jest.fn(),
        options: { host: "localhost", port: 6379 },
    },
}));
jest.mock("../../queues", () => ({
    strategyQueue: { add: jest.fn() }, tradeQueue: {}, aiAnalysisQueue: { add: jest.fn() },
}));
jest.mock("../../models/User", () => ({
    User: Object.assign(jest.fn(), { findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), countDocuments: jest.fn() }),
}));
jest.mock("../../models/Trade", () => ({
    Trade: { find: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn(), findOne: jest.fn() },
    TRADE_STATUSES: ["PENDING", "EXECUTED", "EXIT_PENDING", "CLOSED", "FAILED", "CANCELED", "NEEDS_REVIEW"],
}));
jest.mock("../../models/KillSwitch", () => ({ KillSwitch: { findOne: jest.fn(), findOneAndUpdate: jest.fn() } }));
jest.mock("../../models/Strategy", () => ({ Strategy: { find: jest.fn() } }));
jest.mock("../../services/audit.service", () => ({ writeAuditLog: jest.fn(async () => undefined) }));

import http from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../app";
import { env } from "../../config/env";
import { redis } from "../../config/redis";
import { User } from "../../models/User";
import { signToken } from "../../services/auth.service";
import { resetInFlight } from "../../controllers/chat.controller";

type Fn = jest.Mock<(...a: any[]) => any>;
const U = User as unknown as Record<string, Fn>;
const ID = "507f1f77bcf86cd799439011";
const KEY = "k".repeat(48);
const JWT = signToken({ _id: { toString: () => ID }, role: "user", email: "a@b.c" } as any);
const loginAs = (role: string) =>
    U.findById.mockReturnValue({ select: jest.fn(async () => ({ role, status: "APPROVED", isActive: true, email: "a@b.c" })) });
const auth = { authorization: `Bearer ${JWT}` };

const TOKEN_EVENT = 'event: token\ndata: {"text":"Hello"}\n\n';
const DONE_EVENT = 'event: done\ndata: {"conversation_id":"c1","disclaimer":"d"}\n\n';

// ---- fake agent-platform ----
type Seen = { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: any };
let seen: Seen[] = [];
let behavior: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;
const sse = (res: http.ServerResponse, chunks: string[]) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    chunks.forEach((c) => res.write(c));
    res.end();
};
const json = (status: number, body: unknown) => (_q: http.IncomingMessage, res: http.ServerResponse) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
};
let agent: http.Server;
let agentUrl: string;

let app: FastifyInstance;
let port: number;

beforeAll(async () => {
    agent = http.createServer((req, res) => {
        let data = "";
        req.on("data", (c) => (data += c));
        req.on("end", () => {
            let body: any = data;
            try { body = JSON.parse(data); } catch { /* not json */ }
            seen.push({ method: req.method, url: req.url, headers: req.headers, body });
            behavior(req, res, data);
        });
    });
    await new Promise<void>((r) => agent.listen(0, "127.0.0.1", r));
    agentUrl = `http://127.0.0.1:${(agent.address() as AddressInfo).port}`;

    app = await buildApp();
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => {
    // fetch() keeps sockets alive; drop them so Jest can exit right away.
    agent.closeAllConnections();
    app.server.closeAllConnections();
    await app.close();
    await new Promise((r) => agent.close(r));
});

beforeEach(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    (env as any).AGENT_URL = agentUrl; (env as any).AGENT_INTERNAL_KEY = KEY; (env as any).CHAT_ENABLED = true;
    for (const m of ["findById", "findOne", "find", "countDocuments"]) U[m].mockReset();
    loginAs("user");
    seen = [];
    resetInFlight();
    behavior = (_q, res) => sse(res, [TOKEN_EVENT, DONE_EVENT]);
});
afterEach(() => { (redis.eval as Fn).mockImplementation(async () => [1, 60]); });

const post = (body: unknown, headers: Record<string, string> = auth) =>
    app.inject({ method: "POST", url: "/api/chat", headers, payload: body as any });
const get = (url: string, headers: Record<string, string> = auth) => app.inject({ method: "GET", url, headers });

describe("POST /api/chat: access", () => {
    it("401 without a token, and the agent is never called", async () => {
        expect((await post({ message: "hi" }, {})).statusCode).toBe(401);
        expect(seen).toHaveLength(0);
    });
    it("403 for an unknown role; users and admins are allowed", async () => {
        loginAs("guest");
        expect((await post({ message: "hi" })).statusCode).toBe(403);
        loginAs("admin");
        expect((await post({ message: "hi" })).statusCode).toBe(200);
        loginAs("user");
        expect((await post({ message: "hi" })).statusCode).toBe(200);
    });
    it("429 when the per-user chat rate limit is exceeded", async () => {
        (redis.eval as Fn).mockImplementation(async (_s: string, _n: number, key: string) => (key.includes(":chat:") ? [11, 60] : [1, 60]));
        const res = await post({ message: "hi" });
        expect(res.statusCode).toBe(429);
        expect(res.headers["retry-after"]).toBeDefined();
        expect(seen).toHaveLength(0);
    });
    it("503 when chat is switched off or not configured, without calling the agent", async () => {
        (env as any).CHAT_ENABLED = false;
        expect((await post({ message: "hi" })).statusCode).toBe(503);
        (env as any).CHAT_ENABLED = true; (env as any).AGENT_URL = undefined;
        expect((await post({ message: "hi" })).statusCode).toBe(503);
        expect(seen).toHaveLength(0);
    });
});

describe("POST /api/chat: validation", () => {
    it.each([
        ["an empty message", { message: "" }, /empty/i],
        ["a blank message", { message: "   " }, /empty/i],
        ["a 2001 character message", { message: "x".repeat(2001) }, /too long/i],
        ["a missing message", {}, /./],
        ["a conversation id with a slash", { message: "hi", conversationId: "bad/id" }, /conversation id/i],
        ["a 65 character conversation id", { message: "hi", conversationId: "x".repeat(65) }, /conversation id/i],
    ])("400 for %s and the agent is never called", async (_name, body, msg) => {
        const res = await post(body);
        expect(res.statusCode).toBe(400);
        expect(res.json().message).toMatch(msg);
        expect(seen).toHaveLength(0);
    });
});

describe("POST /api/chat: identity passed to the agent", () => {
    it("streams the agent's events through and sets SSE headers", async () => {
        const res = await post({ message: "hello", conversationId: "c1" });
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
        expect(res.headers["x-accel-buffering"]).toBe("no");
        expect(res.headers["cache-control"]).toMatch(/no-cache/);
        expect(res.body).toBe(TOKEN_EVENT + DONE_EVENT);
        expect(seen[0].url).toBe("/v1/chat");
        expect(seen[0].body).toEqual({ message: "hello", conversation_id: "c1" });
    });

    it("sends the VERIFIED user id, the internal key and the user's own JWT, and never a client-chosen identity", async () => {
        await post({ message: "hi" }, {
            ...auth, "x-user-id": "someone-else", "x-internal-key": "evil", "x-user-token": "evil",
        });
        const h = seen[0].headers;
        expect(h["x-user-id"]).toBe(ID);
        expect(h["x-internal-key"]).toBe(KEY);
        expect(h["x-user-token"]).toBe(JWT);
        expect(h["authorization"]).toBeUndefined();
    });
});

describe("POST /api/chat: agent failures become safe errors", () => {
    it.each([
        [429, "Daily chat limit reached.", 429],
        [503, "Chat is temporarily disabled.", 503],
        [413, "Message too long (max 2000 chars).", 413],
    ])("passes a known agent %i through with its message", async (status, detail, expected) => {
        behavior = json(status, { detail });
        const res = await post({ message: "hi" });
        expect(res.statusCode).toBe(expected);
        expect(res.json().message).toBe(detail);
    });

    it("turns an internal-key rejection into 502 without leaking anything", async () => {
        behavior = json(401, { detail: "Unauthorized" });
        const res = await post({ message: "hi" });
        expect(res.statusCode).toBe(502);
        expect(res.json().message).toBe("Chat service is misconfigured.");
    });

    it("turns agent 500s into a generic 502 (stack traces and hosts stay hidden)", async () => {
        behavior = json(500, { detail: "Traceback ... db=10.0.0.5" });
        const res = await post({ message: "hi" });
        expect(res.statusCode).toBe(502);
        expect(res.body).not.toMatch(/Traceback|10\.0\.0\.5/);
    });

    it("503 when the agent is unreachable", async () => {
        (env as any).AGENT_URL = "http://127.0.0.1:1";
        const res = await post({ message: "hi" });
        expect(res.statusCode).toBe(503);
        expect(res.json().message).toMatch(/unreachable/i);
    });
});

describe("POST /api/chat: real streaming behaviour", () => {
    const realPost = (signal?: AbortSignal) =>
        fetch(`http://127.0.0.1:${port}/api/chat`, {
            method: "POST", signal, headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify({ message: "hi" }),
        });

    it("delivers the first event immediately, not after the whole answer", async () => {
        behavior = (_q, res) => {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(TOKEN_EVENT);
            setTimeout(() => { res.write(DONE_EVENT); res.end(); }, 500);
        };
        const t0 = Date.now();
        const res = await realPost();
        const reader = res.body!.getReader();
        const first = await reader.read();
        const firstAt = Date.now() - t0;
        expect(new TextDecoder().decode(first.value)).toContain("Hello");
        expect(firstAt).toBeLessThan(350);          // the agent only finishes after 500 ms
        let rest = "";
        for (;;) { const r = await reader.read(); if (r.done) break; rest += new TextDecoder().decode(r.value); }
        expect(rest).toContain("event: done");
        expect(Date.now() - t0).toBeGreaterThanOrEqual(450);
    });

    it("stops the agent request when the client disconnects", async () => {
        let agentSawClose!: () => void;
        const closed = new Promise<void>((r) => (agentSawClose = r));
        behavior = (_q, res) => {
            res.on("close", () => { if (!res.writableFinished) agentSawClose(); });
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(TOKEN_EVENT); // then stays open like a slow model
        };
        const ac = new AbortController();
        const res = await realPost(ac.signal);
        await res.body!.getReader().read();
        ac.abort();
        await expect(Promise.race([closed.then(() => "closed"), new Promise((r) => setTimeout(() => r("timeout"), 2000))]))
            .resolves.toBe("closed");
    });

    it("stops waiting for the agent when the client leaves BEFORE the first byte", async () => {
        let closedAt = 0;
        const t0 = Date.now();
        behavior = (_q, res) => {
            res.on("close", () => { if (!res.writableFinished && !closedAt) closedAt = Date.now() - t0; });
            setTimeout(() => { if (!res.destroyed) sse(res, [TOKEN_EVENT, DONE_EVENT]); }, 1500); // slow agent
        };
        const ac = new AbortController();
        const pending = realPost(ac.signal).catch(() => "aborted");
        await new Promise((r) => setTimeout(r, 200));
        ac.abort();
        await pending;
        await new Promise((r) => setTimeout(r, 500));
        expect(closedAt).toBeGreaterThan(0);          // the agent connection was cut...
        expect(closedAt).toBeLessThan(1000);          // ...long before the agent would have answered
    });

    it("allows 2 parallel streams per user, refuses the 3rd, and frees the slot afterwards", async () => {
        const open: http.ServerResponse[] = [];
        behavior = (_q, res) => {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(TOKEN_EVENT);
            open.push(res);
        };
        const drain = async (r: ReadableStreamDefaultReader<Uint8Array>) => { while (!(await r.read()).done) { /* until end */ } };
        const a = (await realPost()).body!.getReader(); await a.read();
        const b = (await realPost()).body!.getReader(); await b.read();
        const third = await post({ message: "hi" });
        expect(third.statusCode).toBe(429);
        expect(third.json().message).toMatch(/wait/i);

        open.forEach((r) => r.end());                // both finish
        await Promise.all([drain(a), drain(b)]);
        behavior = (_q, res) => sse(res, [TOKEN_EVENT, DONE_EVENT]);
        let status = 429;
        for (let i = 0; i < 20 && status !== 200; i++) {
            status = (await post({ message: "hi" })).statusCode;
            if (status !== 200) await new Promise((r) => setTimeout(r, 50));
        }
        expect(status).toBe(200);
    });
});

describe("GET /api/chat/:conversationId/history", () => {
    it("401 without a token", async () => {
        expect((await get("/api/chat/c1/history", {})).statusCode).toBe(401);
    });
    it("400 for a malformed id, without calling the agent", async () => {
        expect((await get("/api/chat/bad.id/history")).statusCode).toBe(400);
        expect(seen).toHaveLength(0);
    });
    it("returns only user/assistant text in a fixed shape and sends the verified identity", async () => {
        behavior = json(200, { messages: [
            { role: "user", text: "q", extra: "internal" },
            { role: "system", text: "hidden prompt" },
            { role: "assistant", text: "a", tool_calls: [1] },
            { role: "assistant", text: 42 },
        ] });
        const res = await get("/api/chat/c1/history");
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ messages: [{ role: "user", text: "q" }, { role: "assistant", text: "a" }] });
        expect(seen[0].url).toBe("/v1/chat/c1/history");
        expect(seen[0].headers["x-user-id"]).toBe(ID);
        expect(seen[0].headers["x-user-token"]).toBe(JWT);
    });
    it("maps agent errors safely", async () => {
        behavior = json(500, { detail: "boom db=10.0.0.5" });
        const res = await get("/api/chat/c1/history");
        expect(res.statusCode).toBe(502);
        expect(res.body).not.toMatch(/10\.0\.0\.5/);
    });
});
