/** Talks to the agent-platform service on the internal network. Never exposed to the browser. */
import { FastifyBaseLogger } from "fastify";
import { env } from "../config/env";
import { AppError } from "../middleware/errorhandler";

export const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const STREAM_TIMEOUT_MS = 120_0000;
export const HISTORY_TIMEOUT_MS = 10_000;
export const MAX_PARALLEL_STREAMS_PER_USER = 2;

export function assertChatAvailable(): { url: string; key: string } {
    if (!env.CHAT_ENABLED || !env.AGENT_URL || !env.AGENT_INTERNAL_KEY) {
        throw new AppError(503, "Chat is not available right now.");
    }
    return { url: env.AGENT_URL.replace(/\/+$/, ""), key: env.AGENT_INTERNAL_KEY };
}

/**
 * Identity headers for the agent. userId comes from the VERIFIED JWT + DB account, never from the
 * client. The user's own token is forwarded only so the agent can use it for MCP tool calls.
 */
export function agentHeaders(key: string, userId: string, token: string): Record<string, string> {
    return { "X-Internal-Key": key, "X-User-Id": userId, "X-User-Token": token };
}

/** Turn an upstream HTTP failure into a safe error. Internal details never reach the client. */
export async function upstreamError(res: Response, log: FastifyBaseLogger): Promise<AppError> {
    let detail = "";
    try {
        const body: any = await res.json();
        if (typeof body?.detail === "string") detail = body.detail.slice(0, 200);
    } catch {
        /* no usable body */
    }
    if ([413, 422, 429, 503].includes(res.status) && detail) return new AppError(res.status, detail);
    if (res.status === 401 || res.status === 403) {
        log.error({ status: res.status }, "agent rejected the internal key: check AGENT_INTERNAL_KEY");
        return new AppError(502, "Chat service is misconfigured.");
    }
    log.warn({ status: res.status }, "agent returned an error");
    return new AppError(502, "Chat service error. Please try again.");
}
