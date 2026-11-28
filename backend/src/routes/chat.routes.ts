import { authenticate } from "../middleware/auth";
import { requireRole } from "../middleware/roleGuard";
import { chatLimiter, chatReadLimiter } from "../middleware/rateLimiter";
import { getChatHistory, postChat } from "../controllers/chat.controller";
import { FastifyInstance } from "fastify";
import { handler } from "../http";

export default async function chatRoutes(app: FastifyInstance): Promise<void> {
    app.addHook("preHandler", authenticate);
    app.addHook("preHandler", requireRole("user", "admin"));

    app.post("/", { preHandler: chatLimiter }, handler(postChat));
    app.get("/:conversationId/history", { preHandler: chatReadLimiter }, handler(getChatHistory));
}
