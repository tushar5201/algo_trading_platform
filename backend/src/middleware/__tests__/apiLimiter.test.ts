import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("../../config/redis", () => ({ redis: { eval: jest.fn(), decr: jest.fn() } }));

import Fastify from "fastify";
import jwt from "jsonwebtoken";
import { redis } from "../../config/redis";
import { apiLimiter } from "../rateLimiter";

type Fn = jest.Mock<(...a: any[]) => any>;
const r = redis as unknown as { eval: Fn };
const SECRET = process.env.JWT_SECRET as string;

/** Redis stand-in that really counts, like the Lua script (INCR + TTL). */
function useCountingRedis() {
    const counts = new Map<string, number>();
    r.eval.mockImplementation(async (_script: string, _n: number, key: string) => {
        const hits = (counts.get(key) ?? 0) + 1;
        counts.set(key, hits);
        return [hits, 60];
    });
    return counts;
}

const tokenFor = (userId: string, secret = SECRET, opts: jwt.SignOptions = {}) =>
    jwt.sign({ userId, role: "user", email: `${userId}@x.io` }, secret, { expiresIn: "1h", ...opts });

async function app() {
    const a = Fastify();
    a.addHook("onRequest", apiLimiter);
    a.get("/api/x", async () => ({ ok: true }));
    await a.ready();
    return a;
}
const get = (a: any, token?: string, ip = "172.18.0.9", scheme = "Bearer") =>
    a.inject({ method: "GET", url: "/api/x", remoteAddress: ip, headers: token ? { authorization: `${scheme} ${token}` } : {} });

describe("global API limiter key", () => {
    beforeEach(() => { r.eval.mockReset(); });

    it("counts a verified token per user, even when every call comes from one IP (the agent container)", async () => {
        const counts = useCountingRedis();
        const a = await app();
        await get(a, tokenFor("alice"));
        await get(a, tokenFor("alice"));
        await get(a, tokenFor("bob"));
        expect(Object.fromEntries(counts)).toEqual({ "r1:api:u:alice": 2, "r1:api:u:bob": 1 });
    });

    it("one user using up the limit does not block another user on the same IP", async () => {
        useCountingRedis();
        const a = await app();
        const alice = tokenFor("alice");
        for (let i = 0; i < 1000; i++) expect((await get(a, alice)).statusCode).toBe(200);
        expect((await get(a, alice)).statusCode).toBe(429);
        expect((await get(a, tokenFor("bob"))).statusCode).toBe(200);
    });

    it("does not trust a forged token: it is counted against the IP, not the user it names", async () => {
        const counts = useCountingRedis();
        const a = await app();
        await get(a, tokenFor("victim", "x".repeat(40)), "203.0.113.7");
        expect([...counts.keys()]).toEqual(["r1:api:203.0.113.7"]);
    });

    it("an expired token is counted against the IP", async () => {
        const counts = useCountingRedis();
        const a = await app();
        await get(a, tokenFor("alice", SECRET, { expiresIn: -10 }), "203.0.113.8");
        expect([...counts.keys()]).toEqual(["r1:api:203.0.113.8"]);
    });

    it("no token, or a header that is not Bearer, is counted against the IP", async () => {
        const counts = useCountingRedis();
        const a = await app();
        await get(a, undefined, "203.0.113.9");
        await get(a, tokenFor("alice"), "203.0.113.10", "Basic");
        expect([...counts.keys()].sort()).toEqual(["r1:api:203.0.113.10", "r1:api:203.0.113.9"]);
    });

    it("random garbage tokens from one IP still share that IP's bucket", async () => {
        const counts = useCountingRedis();
        const a = await app();
        for (let i = 0; i < 5; i++) await get(a, `garbage-${i}`, "203.0.113.11");
        expect(Object.fromEntries(counts)).toEqual({ "r1:api:203.0.113.11": 5 });
    });
});
