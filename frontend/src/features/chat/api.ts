import { parseSSE, type ChatEvent } from './sse';

export interface ChatApi {
    /** Headers added to every request (the logged-in user's Bearer token). */
    getHeaders: () => Record<string, string>;
    chatPath: string;
    historyPath: (conversationId: string) => string;
    /** GET: the user's conversation list. */
    listPath: string;
    /** DELETE: remove one conversation (list entry and stored messages). */
    deletePath: (conversationId: string) => string;
    /** Called on HTTP 401 so the app can log the user out. */
    onUnauthorized?: () => void;
}

export class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export function newId(): string {
    const c = globalThis.crypto;
    return (c?.randomUUID ? c.randomUUID() : `${Date.now()}${Math.random().toString(16).slice(2)}`)
        .replaceAll('-', '')
        .slice(0, 32);
}

async function failure(res: Response, api: ChatApi): Promise<ApiError> {
    if (res.status === 401) api.onUnauthorized?.();
    let message = `Request failed (${res.status})`;
    try {
        const body = await res.json();
        // Fastify errors use `message`, the agent service uses `detail`.
        const text = typeof body?.message === 'string' ? body.message : body?.detail;
        if (typeof text === 'string') message = text;
    } catch {
        /* keep default */
    }
    return new ApiError(res.status, message);
}

export async function* streamChat(
    api: ChatApi,
    message: string,
    conversationId: string,
    signal?: AbortSignal,
): AsyncGenerator<ChatEvent> {
    const res = await fetch(api.chatPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...api.getHeaders() },
        body: JSON.stringify({ message, conversationId }),
        signal,
    });
    if (!res.ok) throw await failure(res, api);
    if (!res.body) throw new ApiError(500, 'Empty response');
    yield* parseSSE(res.body);
}

export interface HistoryItem {
    role: 'user' | 'assistant';
    text: string;
}

export interface ChatSummary {
    id: string;
    title: string;
    updatedAt: number;
}

export async function fetchChats(api: ChatApi): Promise<ChatSummary[]> {
    const res = await fetch(api.listPath, { headers: api.getHeaders() });
    if (!res.ok) throw await failure(res, api);
    const body = await res.json();
    return Array.isArray(body?.conversations) ? (body.conversations as ChatSummary[]) : [];
}

export async function removeChat(api: ChatApi, conversationId: string): Promise<void> {
    const res = await fetch(api.deletePath(conversationId), { method: 'DELETE', headers: api.getHeaders() });
    if (!res.ok) throw await failure(res, api);
}

export async function fetchHistory(api: ChatApi, conversationId: string): Promise<HistoryItem[]> {
    const res = await fetch(api.historyPath(conversationId), { headers: api.getHeaders() });
    if (!res.ok) throw await failure(res, api);
    return (await res.json()).messages as HistoryItem[];
}
