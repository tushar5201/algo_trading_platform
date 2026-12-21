import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../chat/api';
import {
    approveProposal, fetchOpen, fetchProposal, FINISHED, IN_FLIGHT, rejectProposal,
    type OrdersApi, type Proposal,
} from './ordersApi';

export interface OrdersState {
    /** Manual orders are switched on in the backend. */
    enabled: boolean;
    proposal: Proposal | null;
    busy: boolean;
    error: string | null;
}

interface Options {
    /** How often to ask whether a placed order is finished. */
    pollMs?: number;
    /** How long to keep asking before telling the user to look at their trades. */
    pollForMs?: number;
}

const STILL_RUNNING = 'The order is still being placed. Check your trades page in a moment.';

/**
 * The open draft order and what the user does with it. The data always comes from the backend.
 * `trigger` changes whenever the assistant has just drafted something, so the card shows up.
 * Make the caller remount this (key) when the signed-in user changes.
 */
export function useOrders(api: OrdersApi, trigger: number, { pollMs = 2000, pollForMs = 90_000 }: Options = {}) {
    const [state, setState] = useState<OrdersState>({ enabled: false, proposal: null, busy: false, error: null });
    const current = useRef<Proposal | null>(null);
    const generation = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const alive = useRef(true);

    const show = useCallback((patch: Partial<OrdersState>) => {
        if (!alive.current) return;
        if ('proposal' in patch) current.current = patch.proposal ?? null;
        setState((s) => ({ ...s, ...patch }));
    }, []);

    const pollToken = useRef(0);

    const stopPolling = useCallback(() => {
        pollToken.current++; // any loop that is waiting sees a new token and ends
        clearTimeout(timer.current);
        timer.current = undefined;
    }, []);

    const refresh = useCallback(async () => {
        const mine = ++generation.current;
        try {
            const open = await fetchOpen(api);
            if (mine !== generation.current) return;
            // Never replace a card the user is working on or reading the result of.
            const keep = current.current && current.current.status !== 'PENDING';
            show(keep ? { enabled: open.enabled } : { enabled: open.enabled, proposal: open.proposal });
        } catch {
            /* the card is optional: a failed lookup must not break the chat */
        }
    }, [api, show]);

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            stopPolling();
        };
    }, [stopPolling]);

    useEffect(() => {
        void refresh();
    }, [refresh, trigger]);

    /** Ask every pollMs whether the placed order has finished, until it has or the time is up. */
    const poll = useCallback(async (id: string, until: number) => {
        const token = ++pollToken.current;
        for (; ;) {
            await new Promise<void>((resolve) => { timer.current = setTimeout(resolve, pollMs); });
            if (token !== pollToken.current || !alive.current) return;
            try {
                const p = await fetchProposal(api, id);
                if (token !== pollToken.current) return;
                show({ proposal: p });
                if (FINISHED.includes(p.status)) return;
            } catch {
                /* try again until the time is up */
            }
            if (Date.now() >= until) {
                show({ error: STILL_RUNNING });
                return;
            }
        }
    }, [api, pollMs, show]);

    const fail = useCallback(async (e: unknown, id: string) => {
        const message = e instanceof ApiError ? e.message : 'Network error. Please try again.';
        // Someone else decided it, or it ran out: show what the backend now says.
        if (e instanceof ApiError && (e.status === 409 || e.status === 410)) {
            try {
                show({ proposal: await fetchProposal(api, id), error: message });
                return;
            } catch {
                /* fall through */
            }
        }
        show({ error: message });
    }, [api, show]);

    const approve = useCallback(async (password: string) => {
        const p = current.current;
        if (!p) return;
        stopPolling();
        show({ busy: true, error: null });
        try {
            const updated = await approveProposal(api, p.id, password);
            show({ proposal: updated });
            if (IN_FLIGHT.includes(updated.status)) void poll(updated.id, Date.now() + pollForMs);
        } catch (e) {
            await fail(e, p.id);
        } finally {
            show({ busy: false });
        }
    }, [api, fail, poll, pollForMs, show, stopPolling]);

    const reject = useCallback(async () => {
        const p = current.current;
        if (!p) return;
        show({ busy: true, error: null });
        try {
            show({ proposal: await rejectProposal(api, p.id) });
        } catch (e) {
            await fail(e, p.id);
        } finally {
            show({ busy: false });
        }
    }, [api, fail, show]);

    const dismiss = useCallback(() => {
        stopPolling();
        show({ proposal: null, error: null });
        void refresh();
    }, [refresh, show, stopPolling]);

    return { ...state, approve, reject, dismiss };
}