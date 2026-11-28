import { Readable } from "node:stream";
import z from "zod";
import { AppError } from "../middleware/errorhandler";
import { Request, Response } from "../http";
import {
    CONVERSATION_ID, HISTORY_TIMEOUT_MS, MAX_PARALLEL_STREAMS_PER_USER, STREAM_TIMEOUT_MS,
    agentHeaders, assertChatAvailable, upstreamError,
} from "../services/agent.service";

const chatSchema = z.object({
    message: z.string().trim().min(1, "Message is empty").max(2000, "Message too long (max 2000 characters)"),
    conversationId: z.string().regex(CONVERSATION_ID, "Invalid conversation id").optional(),
});

/** In-flight streams per user (one backend instance). Stops one user from tying up sockets. */
const inFlight = new Map<string, number>();
export const resetInFlight = (): void => inFlight.clear();

const bearer = (req: Request): string => (req.headers.authorization ?? "").slice("Bearer ".length);

export const postChat = async (req: Request, reply: Response): Promise<void> => {
    const { url, key } = assertChatAvailable();
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, parsed.error.errors[0].message);

    const userId = String(req.user!.userId);
    if ((inFlight.get(userId) ?? 0) >= MAX_PARALLEL_STREAMS_PER_USER) {
        throw new AppError(429, "Please wait for your current questions to finish.");
    }
    inFlight.set(userId, (inFlight.get(userId) ?? 0) + 1);

    const abort = new AbortController();
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        const left = (inFlight.get(userId) ?? 1) - 1;
        if (left <= 0) inFlight.delete(userId);
        else inFlight.set(userId, left);
    };
    // Fires when the client goes away OR the response finishes. Only abort if it did not finish.
    reply.raw.once("close", () => {
        if (!reply.raw.writableFinished) abort.abort();
        release();
    });

    let upstream: globalThis.Response;
    try {
        upstream = await fetch(`${url}/v1/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...agentHeaders(key, userId, bearer(req)) },
            body: JSON.stringify({ message: parsed.data.message, conversation_id: parsed.data.conversationId }),
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(STREAM_TIMEOUT_MS)]),
        });
    } catch {
        release();
        if (abort.signal.aborted) return; // client left, nothing to answer
        throw new AppError(503, "Chat service is unreachable. Please try again.");
    }

    if (!upstream.ok || !upstream.body) {
        release();
        throw await upstreamError(upstream, req.log);
    }

    reply
        .header("Content-Type", "text/event-stream; charset=utf-8")
        .header("Cache-Control", "no-cache, no-transform")
        .header("X-Accel-Buffering", "no");
    const body = Readable.fromWeb(upstream.body as any);
    body.on("error", () => undefined); // abort on client disconnect surfaces here, expected
    reply.send(body);
};

export const getChatHistory = async (req: Request, reply: Response): Promise<void> => {
    const { url, key } = assertChatAvailable();
    const id = req.params.conversationId;
    if (!CONVERSATION_ID.test(id)) throw new AppError(400, "Invalid conversation id");

    let upstream: globalThis.Response;
    try {
        upstream = await fetch(`${url}/v1/chat/${id}/history`, {
            headers: agentHeaders(key, String(req.user!.userId), bearer(req)),
            signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS),
        });
    } catch {
        throw new AppError(503, "Chat service is unreachable. Please try again.");
    }
    if (!upstream.ok) throw await upstreamError(upstream, req.log);

    // Pass through only what the UI needs, in a fixed shape.
    const raw: any = await upstream.json().catch(() => ({}));
    const messages = (Array.isArray(raw.messages) ? raw.messages : [])
        .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.text === "string")
        .slice(-200)
        .map((m: any) => ({ role: m.role, text: m.text }));
    reply.json({ messages });
};
