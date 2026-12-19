import mongoose, { Document } from "mongoose";

/**
 * A manual order that the assistant drafted. Nothing is sent to the broker from here: the user
 * has to approve it (with their password), and only then does the engine place it.
 *
 * The engine reads these fields as the single source of truth for the order and checks
 * paramsHash before it places anything. Keep the field order of that hash in sync with
 * hashParams() in services/orderProposal.service.ts.
 */
export const PROPOSAL_STATUSES = [
    "PENDING",    // waiting for the user
    "APPROVED",   // user said yes, not queued yet (brief)
    "QUEUED",     // handed to the engine
    "EXECUTING",  // the engine took it
    "DONE",       // order placed, tradeId is set
    "FAILED",     // not placed, see resultMessage
    "REJECTED",   // user said no
    "EXPIRED",    // nobody approved in time, or replaced by a newer proposal
] as const;
export type ProposalStatus = typeof PROPOSAL_STATUSES[number];

export interface IOrderProposal extends Document {
    userId: mongoose.Types.ObjectId;
    status: ProposalStatus;
    symbol: string;
    side: "BUY" | "SELL";
    qty: number;
    orderType: "LIMIT";
    productType: "MIS";
    exchange: "NSE";
    limitPrice: number;
    stopLoss: number;
    takeProfit: number;
    paramsHash: string;
    expiresAt: Date;
    approvedAt: Date | null;
    jobId: string | null;
    tradeId: mongoose.Types.ObjectId | null;
    resultMessage: string;
    createdAt: Date;
    updatedAt: Date;
}

const OrderProposalSchema = new mongoose.Schema<IOrderProposal>({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    status: { type: String, enum: PROPOSAL_STATUSES, default: "PENDING", required: true },
    symbol: { type: String, required: true },
    side: { type: String, enum: ["BUY", "SELL"], required: true },
    qty: { type: Number, required: true },
    orderType: { type: String, enum: ["LIMIT"], required: true },
    productType: { type: String, enum: ["MIS"], required: true },
    exchange: { type: String, enum: ["NSE"], required: true },
    limitPrice: { type: Number, required: true },
    stopLoss: { type: Number, required: true },
    takeProfit: { type: Number, required: true },
    paramsHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    approvedAt: { type: Date, default: null },
    jobId: { type: String, default: null },
    tradeId: { type: mongoose.Schema.Types.ObjectId, ref: "Trade", default: null },
    resultMessage: { type: String, default: "" },
}, { timestamps: true });

OrderProposalSchema.index({ userId: 1, createdAt: -1 });
OrderProposalSchema.index({ userId: 1, approvedAt: 1 });

export const OrderProposal = mongoose.model<IOrderProposal>("OrderProposal", OrderProposalSchema);