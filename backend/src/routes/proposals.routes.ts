import { FastifyInstance } from "fastify";
import { authenticate } from "../middleware/auth";
import { requireRole } from "../middleware/roleGuard";
import { proposalApproveLimiter, proposalCreateLimiter, proposalReadLimiter } from "../middleware/rateLimiter";
import {
    approveProposalHandler, createProposalHandler, getProposalHandler, openProposalHandler, rejectProposalHandler,
} from "../controllers/proposal.controller";
import { handler } from "../http";

export default async function proposalRoutes(app: FastifyInstance): Promise<void> {
    app.addHook("preHandler", authenticate);
    app.addHook("preHandler", requireRole("user"));

    app.post("/", { preHandler: proposalCreateLimiter }, handler(createProposalHandler));
    app.get("/open", { preHandler: proposalReadLimiter }, handler(openProposalHandler));
    app.get("/:id", { preHandler: proposalReadLimiter }, handler(getProposalHandler));
    app.post("/:id/approve", { preHandler: proposalApproveLimiter }, handler(approveProposalHandler));
    app.post("/:id/reject", { preHandler: proposalReadLimiter }, handler(rejectProposalHandler));
}