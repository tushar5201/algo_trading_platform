import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("../../config/redis", () => ({
    redis: {
        eval: jest.fn(async () => [1, 60]),
        decr: jest.fn(), del: jest.fn(), get: jest.fn(async () => null), setex: jest.fn(), ping: jest.fn(),
        options: { host: "localhost", port: 6379 },
    },
}));
jest.mock("../../queues", () => ({
    strategyQueue: { add: jest.fn() }, tradeQueue: {}, aiAnalysisQueue: { add: jest.fn() }, manualOrderQueue: { add: jest.fn() },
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
jest.mock("../../services/orderProposal.service", () => ({
    ...(jest.requireActual("../../services/orderProposal.service") as object),
    createProposal: jest.fn(), getOpenProposal: jest.fn(), getProposal: jest.fn(), approveProposal: jest.fn(), rejectProposal: jest.fn(),
}));

import type { FastifyInstance } from "fastify";
import { buildApp } from "../../app";
import { redis } from "../../config/redis";
import { env } from "../../config/env";
import { AppError } from "../../middleware/errorhandler";
import { User } from "../../models/User";
import { signToken } from "../../services/auth.service";
import * as svc from "../../services/orderProposal.service";

type Fn = jest.Mock<(...a: any[]) => any>;
const U = User as unknown as Record<string, Fn>;
const S = svc as unknown as Record<string, Fn>;
const R = redis as unknown as { eval: Fn; decr: Fn };

const ID = "507f1f77bcf86cd799439011";
const PROPOSAL = "507f1f77bcf86cd799439099";
const JWT = signToken({ _id: { toString: () => ID }, role: "user", email: "a@b.c" } as any);
const auth = { authorization: `Bearer ${JWT}` };
const loginAs = (role: string) =>
    U.findById.mockReturnValue({ select: jest.fn(async () => ({ role, status: "APPROVED", isActive: true, email: "a@b.c" })) });

const good = { symbol: "TCS", side: "BUY", qty: 5, orderType: "LIMIT", limitPrice: 4000, stopLoss: 3950, takeProfit: 4100 };
const view = { id: PROPOSAL, status: "PENDING", symbol: "TCS" };

let app: FastifyInstance;
beforeAll(async () => { app = await buildApp(); await app.ready(); });
afterAll(async () => { await app.close(); });
beforeEach(() => {
    Object.values(S).filter((f) => typeof f.mockReset === "function").forEach((f) => f.mockReset());
    R.eval.mockReset(); R.eval.mockResolvedValue([1, 60]); R.decr.mockReset();
    loginAs("user");
});

const post = (url: string, payload: unknown, headers: Record<string, string> = auth) =>
    app.inject({ method: "POST", url, headers, payload: payload as any });

describe("who may call the proposal routes", () => {
    it("needs a token", async () => {
        const res = await post("/api/proposals", good, {});
        expect(res.statusCode).toBe(401);
        expect(S.createProposal).not.toHaveBeenCalled();
    });

    it("is for the user role only", async () => {
        loginAs("admin");
        expect((await post("/api/proposals", good)).statusCode).toBe(403);
        expect((await post(`/api/proposals/${PROPOSAL}/approve`, { password: "x" })).statusCode).toBe(403);
        expect(S.createProposal).not.toHaveBeenCalled();
        expect(S.approveProposal).not.toHaveBeenCalled();
    });
});

describe("POST /api/proposals", () => {
    it("creates a draft for the signed-in user with 201 and returns only the public view", async () => {
        S.createProposal.mockResolvedValue(view);
        const res = await post("/api/proposals", good);
        expect(res.statusCode).toBe(201);
        expect(res.json()).toEqual({ success: true, data: { proposal: view } });
        expect(S.createProposal).toHaveBeenCalledWith(ID, good);
    });

    it("passes the service's refusals on with their status", async () => {
        S.createProposal.mockRejectedValue(new AppError(403, "Manual orders are switched off"));
        const res = await post("/api/proposals", good);
        expect(res.statusCode).toBe(403);
        expect(res.json().message).toMatch(/switched off/);
    });
});

describe("POST /api/proposals/:id/approve", () => {
    it("needs a password and nothing else", async () => {
        for (const body of [{}, { password: "" }, { password: 123 }, { password: "x", extra: 1 }]) {
            const res = await post(`/api/proposals/${PROPOSAL}/approve`, body);
            expect(res.statusCode).toBe(400);
        }
        expect(S.approveProposal).not.toHaveBeenCalled();
    });

    it("refuses an id that is not an ObjectId", async () => {
        expect((await post("/api/proposals/not-an-id/approve", { password: "x" })).statusCode).toBe(400);
        expect(S.approveProposal).not.toHaveBeenCalled();
    });

    it("approves with the caller's id and the password, and never echoes the password", async () => {
        S.approveProposal.mockResolvedValue({ ...view, status: "QUEUED" });
        const res = await post(`/api/proposals/${PROPOSAL}/approve`, { password: "my-secret-pw" });
        expect(res.statusCode).toBe(200);
        expect(S.approveProposal).toHaveBeenCalledWith(ID, PROPOSAL, "my-secret-pw");
        expect(res.body).not.toContain("my-secret-pw");
    });

    it("limits failed attempts: only a failure keeps its count, a success gives it back", async () => {
        S.approveProposal.mockResolvedValueOnce({ ...view, status: "QUEUED" });
        await post(`/api/proposals/${PROPOSAL}/approve`, { password: "good" });
        await new Promise((r) => setTimeout(r, 20));
        expect(R.decr).toHaveBeenCalledTimes(1);

        R.decr.mockClear();
        S.approveProposal.mockRejectedValueOnce(new AppError(403, "Password is incorrect"));
        const bad = await post(`/api/proposals/${PROPOSAL}/approve`, { password: "bad" });
        await new Promise((r) => setTimeout(r, 20));
        expect(bad.statusCode).toBe(403);
        expect(R.decr).not.toHaveBeenCalled();
    });

    it("answers 429 after too many failed attempts, without calling the service", async () => {
        R.eval.mockResolvedValue([6, 900]);
        const res = await post(`/api/proposals/${PROPOSAL}/approve`, { password: "x" });
        expect(res.statusCode).toBe(429);
        expect(S.approveProposal).not.toHaveBeenCalled();
    });
});

describe("GET and reject", () => {
    it("reads a proposal for the signed-in user", async () => {
        S.getProposal.mockResolvedValue(view);
        const res = await app.inject({ method: "GET", url: `/api/proposals/${PROPOSAL}`, headers: auth });
        expect(res.statusCode).toBe(200);
        expect(S.getProposal).toHaveBeenCalledWith(ID, PROPOSAL);
    });

    it("rejects a proposal for the signed-in user", async () => {
        S.rejectProposal.mockResolvedValue({ ...view, status: "REJECTED" });
        const res = await post(`/api/proposals/${PROPOSAL}/reject`, {});
        expect(res.statusCode).toBe(200);
        expect(S.rejectProposal).toHaveBeenCalledWith(ID, PROPOSAL);
    });
});

describe("GET /api/proposals/open", () => {
    it("answers with my open proposal and is not mistaken for an id", async () => {
        S.getOpenProposal.mockResolvedValue(view);
        const res = await app.inject({ method: "GET", url: "/api/proposals/open", headers: auth });
        expect(res.statusCode).toBe(200);
        expect(res.json().data.proposal).toEqual(view);
        expect(S.getOpenProposal).toHaveBeenCalledWith(ID);
        expect(S.getProposal).not.toHaveBeenCalled();
    });

    it("answers null when there is none, and needs a token", async () => {
        S.getOpenProposal.mockResolvedValue(null);
        const ok = await app.inject({ method: "GET", url: "/api/proposals/open", headers: auth });
        expect(ok.json().data.proposal).toBeNull();
        expect((await app.inject({ method: "GET", url: "/api/proposals/open" })).statusCode).toBe(401);
    });
});

describe("GET /api/proposals/open: the enabled flag", () => {
    it("tells the UI whether manual orders are switched on", async () => {
        S.getOpenProposal.mockResolvedValue(null);
        const off = await app.inject({ method: "GET", url: "/api/proposals/open", headers: auth });
        expect(off.json().data.enabled).toBe(false);
        env.MANUAL_ORDERS_ENABLED = true;
        try {
            const on = await app.inject({ method: "GET", url: "/api/proposals/open", headers: auth });
            expect(on.json().data.enabled).toBe(true);
        } finally {
            env.MANUAL_ORDERS_ENABLED = false;
        }
    });
});