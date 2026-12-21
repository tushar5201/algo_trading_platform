import { ApiError } from '../chat/api';

export type ProposalStatus =
    | 'PENDING' | 'APPROVED' | 'QUEUED' | 'EXECUTING' | 'DONE' | 'FAILED' | 'REJECTED' | 'EXPIRED';

/** A draft order exactly as the backend holds it. The card shows these values, never the assistant's text. */
export interface Proposal {
    id: string;
    status: ProposalStatus;
    symbol: string;
    side: 'BUY' | 'SELL';
    qty: number;
    orderType: 'LIMIT';
    productType: 'MIS';
    exchange: 'NSE';
    limitPrice: number;
    stopLoss: number;
    takeProfit: number;
    notional: number;
    expiresAt: string;
    createdAt: string;
    tradeId: string | null;
    resultMessage: string;
}

export interface OrdersApi {
    /** e.g. /api/proposals */
    base: string;
    /** Headers added to every request (the logged-in user's Bearer token). */
    getHeaders: () => Record<string, string>;
    /** Called on HTTP 401 so the app can log the user out. */
    onUnauthorized?: () => void;
}

/** The order is on its way or finished: nothing left for the user to decide. */
export const IN_FLIGHT: ProposalStatus[] = ['APPROVED', 'QUEUED', 'EXECUTING'];
export const FINISHED: ProposalStatus[] = ['DONE', 'FAILED', 'REJECTED', 'EXPIRED'];

async function request<T>(api: OrdersApi, path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${api.base}${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...api.getHeaders() },
    });
    if (!res.ok) {
        if (res.status === 401) api.onUnauthorized?.();
        let message = `Request failed (${res.status})`;
        try {
            const body = await res.json();
            if (typeof body?.message === 'string') message = body.message;
        } catch {
            /* keep the default */
        }
        throw new ApiError(res.status, message);
    }
    return (await res.json()).data as T;
}

export const fetchOpen = (api: OrdersApi) =>
    request<{ proposal: Proposal | null; enabled: boolean }>(api, '/open');

export const fetchProposal = async (api: OrdersApi, id: string): Promise<Proposal> =>
    (await request<{ proposal: Proposal }>(api, `/${id}`)).proposal;

export const approveProposal = async (api: OrdersApi, id: string, password: string): Promise<Proposal> =>
    (await request<{ proposal: Proposal }>(api, `/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ password }),
    })).proposal;

export const rejectProposal = async (api: OrdersApi, id: string): Promise<Proposal> =>
    (await request<{ proposal: Proposal }>(api, `/${id}/reject`, { method: 'POST', body: '{}' })).proposal;