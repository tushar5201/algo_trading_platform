import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useOrders } from '../useOrders';
import type { OrdersApi, Proposal, ProposalStatus } from '../ordersApi';

const api: OrdersApi = { base: '/api/proposals', getHeaders: () => ({ Authorization: 'Bearer t' }) };
const draft = (status: ProposalStatus, extra: Partial<Proposal> = {}): Proposal => ({
    id: 'p1', status, symbol: 'TCS', side: 'BUY', qty: 5, orderType: 'LIMIT', productType: 'MIS', exchange: 'NSE',
    limitPrice: 4000, stopLoss: 3950, takeProfit: 4100, notional: 20000,
    expiresAt: new Date(Date.now() + 180_000).toISOString(), createdAt: new Date().toISOString(),
    tradeId: null, resultMessage: '', ...extra,
});
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const wrap = (p: Proposal) => ({ success: true, data: { proposal: p } });

let reads: ProposalStatus[];      // what GET /p1 answers, one per call
let readCalls: number;
let open: Proposal | null;
let approveAnswer: () => Promise<Response>;

beforeEach(() => {
    reads = [];
    readCalls = 0;
    open = draft('PENDING');
    approveAnswer = () => json(200, wrap(draft('QUEUED')));
    vi.stubGlobal('fetch', (url: string) => {
        if (url === '/api/proposals/open') return json(200, { success: true, data: { proposal: open, enabled: true } });
        if (url === '/api/proposals/p1/approve') return approveAnswer();
        if (url === '/api/proposals/p1') {
            readCalls++;
            const status = reads.shift() ?? 'EXECUTING';
            return json(200, wrap(draft(status, status === 'DONE' ? { resultMessage: 'placed' } : {})));
        }
        return json(404, { message: 'no' });
    });
});
afterEach(() => vi.unstubAllGlobals());

const loaded = async (opts = { pollMs: 5, pollForMs: 1000 }, trigger = 0) => {
    const hook = renderHook(({ t }) => useOrders(api, t, opts), { initialProps: { t: trigger } });
    await waitFor(() => expect(hook.result.current.proposal?.status).toBe('PENDING'));
    return hook;
};

describe('useOrders polling', () => {
    it('asks again until the order is done, then stops', async () => {
        reads = ['QUEUED', 'EXECUTING', 'DONE'];
        const { result } = await loaded();
        await act(() => result.current.approve('pw'));
        await waitFor(() => expect(result.current.proposal?.status).toBe('DONE'));
        const calls = readCalls;
        expect(calls).toBe(3);
        await new Promise((r) => setTimeout(r, 40));
        expect(readCalls).toBe(calls); // no more questions after it finished
        expect(result.current.busy).toBe(false);
    });

    it('does not ask at all when the answer to the approval is already final', async () => {
        approveAnswer = () => json(200, wrap(draft('DONE', { resultMessage: 'placed' })));
        const { result } = await loaded();
        await act(() => result.current.approve('pw'));
        expect(result.current.proposal?.status).toBe('DONE');
        await new Promise((r) => setTimeout(r, 40));
        expect(readCalls).toBe(0);
    });

    it('stops with a clear message when it takes too long', async () => {
        const { result } = await loaded({ pollMs: 5, pollForMs: 30 });
        await act(() => result.current.approve('pw'));
        await waitFor(() => expect(result.current.error).toMatch(/still being placed/));
        const calls = readCalls;
        await new Promise((r) => setTimeout(r, 40));
        expect(readCalls).toBe(calls);
    });

    it('stops asking when the page is closed', async () => {
        const { result, unmount } = await loaded();
        await act(() => result.current.approve('pw'));
        await waitFor(() => expect(readCalls).toBeGreaterThan(0));
        unmount();
        await new Promise((r) => setTimeout(r, 15));
        const calls = readCalls;
        await new Promise((r) => setTimeout(r, 40));
        expect(readCalls).toBe(calls);
    });

    it('a failed read does not end the wait', async () => {
        const { result } = await loaded();
        let n = 0;
        const original = globalThis.fetch;
        vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
            if (url === '/api/proposals/p1' && n++ < 2) return Promise.reject(new Error('offline'));
            if (url === '/api/proposals/p1') return json(200, wrap(draft('DONE', { resultMessage: 'placed' })));
            return original(url, init);
        });
        await act(() => result.current.approve('pw'));
        await waitFor(() => expect(result.current.proposal?.status).toBe('DONE'));
    });
});

describe('useOrders decisions', () => {
    it('if someone else decided it first (409), shows what the backend now says', async () => {
        approveAnswer = () => json(409, { message: 'This proposal was already decided or has expired' });
        reads = ['REJECTED'];
        const { result } = await loaded();
        await act(() => result.current.approve('pw'));
        expect(result.current.proposal?.status).toBe('REJECTED');
        expect(result.current.error).toMatch(/already decided/);
        expect(readCalls).toBe(1); // one read to sync, no polling
    });

    it('does not poll after a wrong password', async () => {
        approveAnswer = () => json(403, { message: 'Password is incorrect' });
        const { result } = await loaded();
        await act(() => result.current.approve('bad'));
        expect(result.current.error).toBe('Password is incorrect');
        expect(result.current.proposal?.status).toBe('PENDING');
        await new Promise((r) => setTimeout(r, 30));
        expect(readCalls).toBe(0);
    });

    it('a network error gives a plain message and keeps the draft', async () => {
        approveAnswer = () => Promise.reject(new Error('offline'));
        const { result } = await loaded();
        await act(() => result.current.approve('pw'));
        expect(result.current.error).toMatch(/Network error/);
        expect(result.current.proposal?.status).toBe('PENDING');
        expect(result.current.busy).toBe(false);
    });

    it('a later lookup never wipes a finished card the user is reading', async () => {
        reads = ['DONE'];
        const { result, rerender } = await loaded({ pollMs: 5, pollForMs: 1000 }, 0);
        await act(() => result.current.approve('pw'));
        await waitFor(() => expect(result.current.proposal?.status).toBe('DONE'));
        open = null;
        rerender({ t: 1 });
        await new Promise((r) => setTimeout(r, 30));
        expect(result.current.proposal?.status).toBe('DONE');
        act(() => result.current.dismiss());
        await waitFor(() => expect(result.current.proposal).toBeNull());
    });

    it('a new draft replaces an old pending one on the next lookup', async () => {
        const { result, rerender } = await loaded();
        open = draft('PENDING', { id: 'p2', symbol: 'INFY' });
        rerender({ t: 1 });
        await waitFor(() => expect(result.current.proposal?.symbol).toBe('INFY'));
    });
});