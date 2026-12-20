import crypto from "crypto";
import mongoose from "mongoose";
import { z } from "zod";
import { env } from "../config/env";
import { AppError } from "../middleware/errorhandler";
import { KillSwitch } from "../models/KillSwitch";
import { IOrderProposal, OrderProposal } from "../models/OrderProposal";
import { User } from "../models/User";
import { manualOrderQueue } from "../queues";
import type { ManualOrderJob } from "../queues/jobTypes";
import { writeAuditLog } from "./audit.service";
import { comparePassword } from "./auth.service";

/**
 * Manual orders: the assistant drafts, the user approves, the engine places.
 *
 * Rules that are enforced here, in code, and not left to the model:
 *  - switched off unless MANUAL_ORDERS_ENABLED=true, and no symbol is allowed until it is listed
 *  - LIMIT orders only (without a live price the backend cannot know the real order value)
 *  - stop loss and take profit are required and must sit on the correct side of the price
 *  - the exchange (NSE) and the product (MIS) are fixed here and cannot be chosen by the caller
 *  - approving needs the user's password again, so a token alone is not enough
 *  - approval is one atomic step, PENDING to APPROVED, so a proposal can only be approved once
 */

const price = () => z.number().positive().max(1_000_000)
    .refine((v) => Math.round(v * 100) / 100 === v, "Prices can have at most 2 decimals");

export const proposalInput = z.object({
    symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9&-]{1,20}$/, "Invalid symbol"),
    side: z.enum(["BUY", "SELL"]),
    qty: z.number().int().positive(),
    orderType: z.literal("LIMIT", { errorMap: () => ({ message: "Only LIMIT orders are supported" }) }),
    limitPrice: price(),
    stopLoss: price(),
    takeProfit: price(),
}).strict();
export type ProposalInput = z.infer<typeof proposalInput>;

export const approveInput = z.object({ password: z.string().min(1).max(72) }).strict();

const round2 = (v: number): number => Math.round(v * 100) / 100;

function assertBusinessRules(i: ProposalInput): void {
    if (!env.MANUAL_ORDER_SYMBOLS.includes(i.symbol)) {
        throw new AppError(403, `${i.symbol} is not enabled for manual orders`);
    }
    if (i.qty > env.MANUAL_ORDER_MAX_QTY) {
        throw new AppError(400, `Quantity is above the limit of ${env.MANUAL_ORDER_MAX_QTY}`);
    }
    const notional = round2(i.qty * i.limitPrice);
    if (notional > env.MANUAL_ORDER_MAX_NOTIONAL) {
        throw new AppError(400, `Order value ${notional} is above the limit of ${env.MANUAL_ORDER_MAX_NOTIONAL}`);
    }
    if (i.side === "BUY" && !(i.stopLoss < i.limitPrice && i.limitPrice < i.takeProfit)) {
        throw new AppError(400, "For a BUY, the stop loss must be below the price and the take profit above it");
    }
    if (i.side === "SELL" && !(i.takeProfit < i.limitPrice && i.limitPrice < i.stopLoss)) {
        throw new AppError(400, "For a SELL, the take profit must be below the price and the stop loss above it");
    }
}

/** Same order of fields as the engine uses when it checks the proposal. */
export function hashParams(userId: string, p: {
    symbol: string; side: string; qty: number; orderType: string; productType: string;
    exchange: string; limitPrice: number; stopLoss: number; takeProfit: number;
}): string {
    return crypto.createHash("sha256").update(JSON.stringify([
        userId, p.symbol, p.side, p.qty, p.orderType, p.productType, p.exchange,
        p.limitPrice, p.stopLoss, p.takeProfit,
    ])).digest("hex");
}

/** What the client may see. Never the hash, never anything secret. */
export function toPublic(p: IOrderProposal) {
    return {
        id: String(p._id),
        status: p.status,
        symbol: p.symbol,
        side: p.side,
        qty: p.qty,
        orderType: p.orderType,
        productType: p.productType,
        exchange: p.exchange,
        limitPrice: p.limitPrice,
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
        notional: round2(p.qty * p.limitPrice),
        expiresAt: p.expiresAt,
        createdAt: p.createdAt,
        tradeId: p.tradeId ? String(p.tradeId) : null,
        resultMessage: p.resultMessage,
    };
}

/** Start of today in India (IST, UTC+5:30), as a UTC date. */
export function istDayStartUtc(now: Date = new Date()): Date {
    const IST_MS = 5.5 * 3600 * 1000;
    const t = new Date(now.getTime() + IST_MS);
    t.setUTCHours(0, 0, 0, 0);
    return new Date(t.getTime() - IST_MS);
}

async function assertSwitchedOn(userId: string): Promise<void> {
    if (!env.MANUAL_ORDERS_ENABLED) throw new AppError(403, "Manual orders are switched off");
    if (await KillSwitch.findOne({ scope: "global", isActive: true })) {
        throw new AppError(403, "Trading is halted by the platform");
    }
    if (await KillSwitch.findOne({ scope: "user", userId: new mongoose.Types.ObjectId(userId), isActive: true })) {
        throw new AppError(403, "Trading is halted for your account");
    }
}

async function loadOwned(userId: string, id: string): Promise<IOrderProposal> {
    const p = await OrderProposal.findOne({ _id: id, userId: new mongoose.Types.ObjectId(userId) });
    if (!p) throw new AppError(404, "Proposal not found");
    return p;
}

async function expireIfNeeded(p: IOrderProposal): Promise<void> {
    if (p.status === "PENDING" && p.expiresAt.getTime() <= Date.now()) {
        await OrderProposal.updateOne(
            { _id: p._id, status: "PENDING" },
            { $set: { status: "EXPIRED", resultMessage: "Expired before it was approved" } },
        );
        p.status = "EXPIRED";
    }
}

export async function createProposal(userId: string, body: unknown) {
    await assertSwitchedOn(userId);
    const input = proposalInput.parse(body);
    assertBusinessRules(input);

    const owner = new mongoose.Types.ObjectId(userId);
    // Only one open proposal per user: a new one replaces the old one.
    await OrderProposal.updateMany(
        { userId: owner, status: "PENDING" },
        { $set: { status: "EXPIRED", resultMessage: "Replaced by a newer proposal" } },
    );

    const fixed = { ...input, productType: "MIS" as const, exchange: "NSE" as const };
    const doc = await OrderProposal.create({
        userId: owner,
        ...fixed,
        paramsHash: hashParams(userId, fixed),
        expiresAt: new Date(Date.now() + env.MANUAL_ORDER_TTL_SECONDS * 1000),
    });
    await writeAuditLog(userId, "user", "ORDER_PROPOSAL_CREATED", String(doc._id), {
        symbol: input.symbol, side: input.side, qty: input.qty, limitPrice: input.limitPrice,
    });
    return toPublic(doc);
}

/** The user's open (PENDING, not expired) proposal, or null. There is at most one: a new one replaces the old. */
export async function getOpenProposal(userId: string) {
    const p = await OrderProposal.findOne({ userId: new mongoose.Types.ObjectId(userId), status: "PENDING" });
    if (!p) return null;
    await expireIfNeeded(p);
    return p.status === "PENDING" ? toPublic(p) : null;
}

export async function getProposal(userId: string, id: string) {
    const p = await loadOwned(userId, id);
    await expireIfNeeded(p);
    return toPublic(p);
}

export async function rejectProposal(userId: string, id: string) {
    const owner = new mongoose.Types.ObjectId(userId);
    const rejected = await OrderProposal.findOneAndUpdate(
        { _id: id, userId: owner, status: "PENDING" },
        { $set: { status: "REJECTED", resultMessage: "Rejected by you" } },
        { new: true },
    );
    if (rejected) {
        await writeAuditLog(userId, "user", "ORDER_PROPOSAL_REJECTED", id);
        return toPublic(rejected);
    }
    const p = await loadOwned(userId, id);
    throw new AppError(409, `This proposal is already ${p.status.toLowerCase()}`);
}

export async function approveProposal(userId: string, id: string, password: string) {
    await assertSwitchedOn(userId);
    const owner = new mongoose.Types.ObjectId(userId);

    const p = await loadOwned(userId, id);
    await expireIfNeeded(p);
    if (p.status === "EXPIRED") throw new AppError(410, "This proposal has expired. Ask for a new one.");
    if (p.status !== "PENDING") throw new AppError(409, `This proposal is already ${p.status.toLowerCase()}`);

    // Step-up: the password, checked before anything is consumed. A wrong password changes nothing.
    const account = await User.findById(userId).select("+passwordHash");
    const ok = account?.passwordHash ? await comparePassword(password, account.passwordHash) : false;
    if (!ok) {
        await writeAuditLog(userId, "user", "ORDER_APPROVAL_BAD_PASSWORD", id);
        throw new AppError(403, "Password is incorrect");
    }

    const usedToday = await OrderProposal.countDocuments({ userId: owner, approvedAt: { $gte: istDayStartUtc() } });
    if (usedToday >= env.MANUAL_ORDER_DAILY_MAX) {
        throw new AppError(429, `Daily limit of ${env.MANUAL_ORDER_DAILY_MAX} manual orders reached`);
    }

    // The single step that makes an approval happen at most once.
    const now = new Date();
    const approved = await OrderProposal.findOneAndUpdate(
        { _id: p._id, userId: owner, status: "PENDING", expiresAt: { $gt: now } },
        { $set: { status: "APPROVED", approvedAt: now } },
        { new: true },
    );
    if (!approved) throw new AppError(409, "This proposal was already decided or has expired");

    const jobId = `manual-order-${id}`;
    try {
        await manualOrderQueue.add("manual-order", {
            jobType: "MANUAL_ORDER",
            proposalId: id,
            userId,
            paramsHash: approved.paramsHash,
            timestamp: now.toISOString(),
        } satisfies ManualOrderJob, { jobId });
    } catch {
        const message = "Could not queue the order. Nothing was sent to the broker.";
        await OrderProposal.updateOne({ _id: approved._id }, { $set: { status: "FAILED", resultMessage: message } });
        await writeAuditLog(userId, "user", "ORDER_PROPOSAL_QUEUE_FAILED", id);
        throw new AppError(503, message);
    }

    const queued = await OrderProposal.findOneAndUpdate(
        { _id: approved._id, status: "APPROVED" },
        { $set: { status: "QUEUED", jobId } },
        { new: true },
    );
    await writeAuditLog(userId, "user", "ORDER_PROPOSAL_APPROVED", id, {
        symbol: approved.symbol, side: approved.side, qty: approved.qty, limitPrice: approved.limitPrice,
    });
    return toPublic(queued ?? approved);
}