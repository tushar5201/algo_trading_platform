import { beforeEach, describe, expect, it, jest } from "@jest/globals";

/**
 * A small in-memory stand-in for the OrderProposal collection. It applies the same conditions the
 * service puts in its queries (status, owner, expiry), so these tests prove the service asks
 * Mongo the right questions. Mongo itself makes one findOneAndUpdate atomic; that is not
 * tested here.
 */
jest.mock("../../models/OrderProposal", () => {
    const mongoose = jest.requireActual("mongoose") as typeof import("mongoose");
    const rows: any[] = [];
    const same = (a: unknown, b: unknown) => String(a) === String(b);
    const test = (v: any, cond: any): boolean => {
        if (cond && typeof cond === "object" && !(cond instanceof Date) && !(cond instanceof mongoose.Types.ObjectId)
            && Object.keys(cond).every((k) => k.startsWith("$"))) {
            return Object.entries(cond).every(([op, x]: [string, any]) =>
                op === "$gt" ? v > x : op === "$gte" ? v >= x : op === "$in" ? x.some((y: any) => same(y, v)) : false);
        }
        return same(v, cond);
    };
    const find = (f: any) => rows.filter((r) => Object.entries(f).every(([k, c]) => test(r[k], c)));
    const copy = (r: any) => (r ? { ...r } : null);
    return {
        PROPOSAL_STATUSES: [],
        OrderProposal: {
            __rows: rows,
            create: async (d: any) => {
                const r = { _id: new mongoose.Types.ObjectId(), status: "PENDING", approvedAt: null, tradeId: null,
                    jobId: null, resultMessage: "", createdAt: new Date(), ...d };
                rows.push(r);
                return { ...r };
            },
            findOne: async (f: any) => copy(find(f)[0]),
            countDocuments: async (f: any) => find(f).length,
            updateOne: async (f: any, u: any) => { const r = find(f)[0]; if (r) Object.assign(r, u.$set); },
            updateMany: async (f: any, u: any) => { find(f).forEach((r) => Object.assign(r, u.$set)); },
            findOneAndUpdate: async (f: any, u: any) => { const r = find(f)[0]; if (!r) return null; Object.assign(r, u.$set); return { ...r }; },
        },
    };
});
jest.mock("../../models/KillSwitch", () => ({ KillSwitch: { findOne: jest.fn() } }));
jest.mock("../../models/User", () => ({ User: { findById: jest.fn() } }));
jest.mock("../../queues", () => ({ manualOrderQueue: { add: jest.fn() } }));
jest.mock("../audit.service", () => ({ writeAuditLog: jest.fn(async () => undefined) }));

import bcrypt from "bcryptjs";
import { env } from "../../config/env";
import { KillSwitch } from "../../models/KillSwitch";
import { OrderProposal } from "../../models/OrderProposal";
import { User } from "../../models/User";
import { manualOrderQueue } from "../../queues";
import { writeAuditLog } from "../audit.service";
import {
    approveProposal, createProposal, getOpenProposal, getProposal, hashParams, istDayStartUtc, rejectProposal,
} from "../orderProposal.service";

type Fn = jest.Mock<(...a: any[]) => any>;
const rows = (OrderProposal as any).__rows as any[];
const ks = KillSwitch.findOne as unknown as Fn;
const findUser = User.findById as unknown as Fn;
const add = manualOrderQueue.add as unknown as Fn;
const audit = writeAuditLog as unknown as Fn;

const ME = "507f1f77bcf86cd799439011";
const OTHER = "507f1f77bcf86cd799439022";
const PASSWORD = "right-password";
const HASH = bcrypt.hashSync(PASSWORD, 4);
const good = { symbol: "TCS", side: "BUY", qty: 5, orderType: "LIMIT", limitPrice: 4000, stopLoss: 3950, takeProfit: 4100 };

const expectError = async (p: Promise<unknown>, status: number, text?: RegExp) => {
    const err: any = await p.then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect(err.statusCode ?? 400).toBe(status);
    if (text) expect(err.message).toMatch(text);
};

beforeEach(() => {
    rows.length = 0;
    env.MANUAL_ORDERS_ENABLED = true;
    env.MANUAL_ORDER_SYMBOLS = ["TCS", "INFY"];
    env.MANUAL_ORDER_MAX_QTY = 10;
    env.MANUAL_ORDER_MAX_NOTIONAL = 50000;
    env.MANUAL_ORDER_DAILY_MAX = 5;
    env.MANUAL_ORDER_TTL_SECONDS = 180;
    ks.mockReset(); ks.mockResolvedValue(null);
    findUser.mockReset(); findUser.mockReturnValue({ select: async () => ({ passwordHash: HASH }) });
    add.mockReset(); add.mockResolvedValue({ id: "j" });
    audit.mockClear();
});

describe("createProposal: what may be drafted", () => {
    it("is switched off by default", async () => {
        env.MANUAL_ORDERS_ENABLED = false;
        await expectError(createProposal(ME, good), 403, /switched off/);
        expect(rows).toHaveLength(0);
    });

    it("is blocked by the global and by the user kill switch", async () => {
        ks.mockResolvedValueOnce({ scope: "global" });
        await expectError(createProposal(ME, good), 403, /halted by the platform/);
        ks.mockResolvedValueOnce(null).mockResolvedValueOnce({ scope: "user" });
        await expectError(createProposal(ME, good), 403, /halted for your account/);
        expect(rows).toHaveLength(0);
    });

    it("allows no symbol until it is listed", async () => {
        env.MANUAL_ORDER_SYMBOLS = [];
        await expectError(createProposal(ME, good), 403, /not enabled/);
        env.MANUAL_ORDER_SYMBOLS = ["TCS"];
        await expectError(createProposal(ME, { ...good, symbol: "RELIANCE" }), 403, /RELIANCE is not enabled/);
        expect(rows).toHaveLength(0);
    });

    it("rejects a quantity or an order value above the limits", async () => {
        await expectError(createProposal(ME, { ...good, qty: 11, limitPrice: 100, stopLoss: 90, takeProfit: 110 }), 400, /Quantity is above/);
        await expectError(createProposal(ME, { ...good, qty: 10, limitPrice: 6000, stopLoss: 5900, takeProfit: 6100 }), 400, /Order value 60000/);
        expect(rows).toHaveLength(0);
    });

    it("needs the stop loss and the take profit on the correct side of the price", async () => {
        await expectError(createProposal(ME, { ...good, stopLoss: 4050 }), 400, /BUY/);
        await expectError(createProposal(ME, { ...good, takeProfit: 3990 }), 400, /BUY/);
        const sell = { ...good, side: "SELL", stopLoss: 4050, takeProfit: 3900 };
        await createProposal(ME, sell);
        await expectError(createProposal(ME, { ...sell, stopLoss: 3950 }), 400, /SELL/);
    });

    it("refuses market orders, missing stop loss, unknown or extra fields, and odd numbers", async () => {
        await expectError(createProposal(ME, { ...good, orderType: "MARKET" }), 400, /Only LIMIT/);
        const { stopLoss: _s, ...noStop } = good;
        await expectError(createProposal(ME, noStop), 400);
        await expectError(createProposal(ME, { ...good, productType: "CNC" }), 400);
        await expectError(createProposal(ME, { ...good, exchange: "BSE" }), 400);
        await expectError(createProposal(ME, { ...good, qty: 1.5 }), 400);
        await expectError(createProposal(ME, { ...good, qty: "5" }), 400);
        await expectError(createProposal(ME, { ...good, limitPrice: 4000.123 }), 400, /2 decimals/);
        await expectError(createProposal(ME, { ...good, symbol: "TCS; DROP" }), 400);
        expect(rows).toHaveLength(0);
    });
});

describe("createProposal: what is stored", () => {
    it("stores a PENDING draft with fixed exchange and product, an expiry and a hash, and returns no hash", async () => {
        const out: any = await createProposal(ME, { ...good, symbol: " tcs " });
        expect(rows).toHaveLength(1);
        const r = rows[0];
        expect(r).toMatchObject({ status: "PENDING", symbol: "TCS", productType: "MIS", exchange: "NSE", orderType: "LIMIT" });
        expect(String(r.userId)).toBe(ME);
        expect(r.expiresAt.getTime()).toBeGreaterThan(Date.now() + 170_000);
        expect(r.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 181_000);
        expect(r.paramsHash).toBe(hashParams(ME, r));
        expect(out.status).toBe("PENDING");
        expect(out.notional).toBe(20000);
        expect(JSON.stringify(out)).not.toMatch(/paramsHash|passwordHash|userId/);
    });

    it("a new proposal replaces the open one", async () => {
        await createProposal(ME, good);
        await createProposal(ME, { ...good, symbol: "INFY" });
        expect(rows.map((r) => r.status)).toEqual(["EXPIRED", "PENDING"]);
    });

    it("never touches another user's open proposal", async () => {
        await createProposal(OTHER, good);
        await createProposal(ME, good);
        expect(rows.map((r) => r.status)).toEqual(["PENDING", "PENDING"]);
    });
});

const draft = async () => String((await createProposal(ME, good) as any).id);

describe("approveProposal", () => {
    it("with the right password: queues exactly one job that only points at the proposal", async () => {
        const id = await draft();
        const out: any = await approveProposal(ME, id, PASSWORD);
        expect(out.status).toBe("QUEUED");
        expect(add).toHaveBeenCalledTimes(1);
        const [name, payload, opts] = add.mock.calls[0];
        expect(name).toBe("manual-order");
        expect(opts).toEqual({ jobId: `manual-order-${id}` });
        expect(payload).toMatchObject({ jobType: "MANUAL_ORDER", proposalId: id, userId: ME, paramsHash: rows[0].paramsHash });
        expect(JSON.stringify(payload)).not.toMatch(new RegExp(`${PASSWORD}|limitPrice|stopLoss|qty`));
        expect(rows[0]).toMatchObject({ status: "QUEUED", jobId: `manual-order-${id}` });
        expect(rows[0].approvedAt).toBeInstanceOf(Date);
        expect(audit.mock.calls.map((c) => c[2])).toContain("ORDER_PROPOSAL_APPROVED");
    });

    it("a wrong password changes nothing: still PENDING, nothing queued, and the attempt is logged", async () => {
        const id = await draft();
        await expectError(approveProposal(ME, id, "wrong"), 403, /Password is incorrect/);
        expect(rows[0].status).toBe("PENDING");
        expect(add).not.toHaveBeenCalled();
        expect(audit.mock.calls.map((c) => c[2])).toContain("ORDER_APPROVAL_BAD_PASSWORD");
        await approveProposal(ME, id, PASSWORD);
        expect(rows[0].status).toBe("QUEUED");
    });

    it("an account without a password hash can never approve", async () => {
        const id = await draft();
        findUser.mockReturnValue({ select: async () => ({}) });
        await expectError(approveProposal(ME, id, ""), 403);
        findUser.mockReturnValue({ select: async () => null });
        await expectError(approveProposal(ME, id, "x"), 403);
        expect(add).not.toHaveBeenCalled();
    });

    it("cannot be approved twice, one after the other", async () => {
        const id = await draft();
        await approveProposal(ME, id, PASSWORD);
        await expectError(approveProposal(ME, id, PASSWORD), 409, /already queued/);
        expect(add).toHaveBeenCalledTimes(1);
    });

    it("cannot be approved twice at the same moment: one wins, one job", async () => {
        const id = await draft();
        const results = await Promise.allSettled([approveProposal(ME, id, PASSWORD), approveProposal(ME, id, PASSWORD)]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
        expect(add).toHaveBeenCalledTimes(1);
    });

    it("an expired proposal is refused, marked EXPIRED, and the password is not even checked", async () => {
        const id = await draft();
        rows[0].expiresAt = new Date(Date.now() - 1000);
        await expectError(approveProposal(ME, id, PASSWORD), 410, /expired/);
        expect(rows[0].status).toBe("EXPIRED");
        expect(findUser).not.toHaveBeenCalled();
        expect(add).not.toHaveBeenCalled();
    });

    it("a proposal that runs out between the checks and the approval is still refused", async () => {
        const id = await draft();
        findUser.mockReturnValue({ select: async () => { rows[0].expiresAt = new Date(Date.now() - 1); return { passwordHash: HASH }; } });
        await expectError(approveProposal(ME, id, PASSWORD), 409);
        expect(add).not.toHaveBeenCalled();
    });

    it("another user's proposal looks like it does not exist", async () => {
        const id = await draft();
        await expectError(approveProposal(OTHER, id, PASSWORD), 404);
        expect(rows[0].status).toBe("PENDING");
        expect(add).not.toHaveBeenCalled();
    });

    it("stops at the daily limit, and the proposal stays open", async () => {
        env.MANUAL_ORDER_DAILY_MAX = 2;
        for (let i = 0; i < 2; i++) { await approveProposal(ME, await draft(), PASSWORD); }
        const id = await draft();
        await expectError(approveProposal(ME, id, PASSWORD), 429, /Daily limit of 2/);
        expect(rows.at(-1).status).toBe("PENDING");
        expect(add).toHaveBeenCalledTimes(2);
    });

    it("yesterday's approvals do not count against today", async () => {
        env.MANUAL_ORDER_DAILY_MAX = 1;
        await approveProposal(ME, await draft(), PASSWORD);
        rows[0].approvedAt = new Date(istDayStartUtc().getTime() - 60_000);
        await approveProposal(ME, await draft(), PASSWORD);
        expect(add).toHaveBeenCalledTimes(2);
    });

    it("is refused when orders are switched off or a kill switch is on, even after the draft exists", async () => {
        const id = await draft();
        env.MANUAL_ORDERS_ENABLED = false;
        await expectError(approveProposal(ME, id, PASSWORD), 403, /switched off/);
        env.MANUAL_ORDERS_ENABLED = true;
        ks.mockResolvedValueOnce({ scope: "global" });
        await expectError(approveProposal(ME, id, PASSWORD), 403, /halted/);
        expect(rows[0].status).toBe("PENDING");
        expect(add).not.toHaveBeenCalled();
    });

    it("if the queue is down: FAILED, a clear message, and no retry", async () => {
        const id = await draft();
        add.mockRejectedValue(new Error("redis down"));
        await expectError(approveProposal(ME, id, PASSWORD), 503, /Nothing was sent to the broker/);
        expect(rows[0]).toMatchObject({ status: "FAILED" });
        expect(add).toHaveBeenCalledTimes(1);
        await expectError(approveProposal(ME, id, PASSWORD), 409, /already failed/);
    });
});

describe("rejectProposal and getProposal", () => {
    it("rejects an open proposal once, and only for its owner", async () => {
        const id = await draft();
        await expectError(rejectProposal(OTHER, id), 404);
        expect(((await rejectProposal(ME, id)) as any).status).toBe("REJECTED");
        await expectError(rejectProposal(ME, id), 409, /already rejected/);
        await expectError(approveProposal(ME, id, PASSWORD), 409, /already rejected/);
        expect(add).not.toHaveBeenCalled();
    });

    it("cannot reject something that is already queued", async () => {
        const id = await draft();
        await approveProposal(ME, id, PASSWORD);
        await expectError(rejectProposal(ME, id), 409, /already queued/);
    });

    it("reads show the owner's proposal only, and show a stale one as EXPIRED", async () => {
        const id = await draft();
        await expectError(getProposal(OTHER, id), 404);
        rows[0].expiresAt = new Date(Date.now() - 1000);
        expect(((await getProposal(ME, id)) as any).status).toBe("EXPIRED");
        expect(rows[0].status).toBe("EXPIRED");
    });
});

describe("istDayStartUtc", () => {
    it("starts the day at 00:00 in India, which is 18:30 UTC the day before", () => {
        expect(istDayStartUtc(new Date("2026-12-18T05:00:00Z")).toISOString()).toBe("2026-12-17T18:30:00.000Z");
        expect(istDayStartUtc(new Date("2026-12-18T19:00:00Z")).toISOString()).toBe("2026-12-18T18:30:00.000Z");
    });
});

describe("getOpenProposal", () => {
    it("returns my pending proposal, and null when I have none", async () => {
        expect(await getOpenProposal(ME)).toBeNull();
        const id = await draft();
        expect(((await getOpenProposal(ME)) as any).id).toBe(id);
    });

    it("never returns another user's proposal", async () => {
        await createProposal(OTHER, good);
        expect(await getOpenProposal(ME)).toBeNull();
    });

    it("does not return one that is decided, and marks a stale one EXPIRED", async () => {
        const id = await draft();
        await rejectProposal(ME, id);
        expect(await getOpenProposal(ME)).toBeNull();
        await draft();
        rows.at(-1).expiresAt = new Date(Date.now() - 1000);
        expect(await getOpenProposal(ME)).toBeNull();
        expect(rows.at(-1).status).toBe("EXPIRED");
    });
});