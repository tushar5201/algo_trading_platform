import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { Proposal } from './ordersApi';
import { IN_FLIGHT } from './ordersApi';

interface Props {
    proposal: Proposal;
    busy: boolean;
    error: string | null;
    onApprove: (password: string) => Promise<void>;
    onReject: () => void;
    onDismiss: () => void;
}

const rupees = (n: number) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 }).format(n);

function useNow(everyMs: number) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), everyMs);
        return () => clearInterval(id);
    }, [everyMs]);
    return now;
}

const clock = (ms: number) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function Row({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex items-baseline justify-between gap-4 text-sm">
            <dt className="text-gray-500 dark:text-gray-400">{label}</dt>
            <dd className="font-medium tabular-nums text-gray-900 dark:text-white">{value}</dd>
        </div>
    );
}

const FINAL_TEXT: Record<string, string> = {
    DONE: 'Order placed',
    FAILED: 'Order not placed',
    REJECTED: 'Rejected. Nothing was sent to the broker.',
    EXPIRED: 'Expired. Nothing was sent to the broker. Ask the assistant for a new draft.',
};

export default function ProposalCard({ proposal: p, busy, error, onApprove, onReject, onDismiss }: Props) {
    const [password, setPassword] = useState('');
    const now = useNow(1000);
    const left = new Date(p.expiresAt).getTime() - now;
    const pending = p.status === 'PENDING';
    const expired = pending && left <= 0;
    const canApprove = pending && !expired && !busy && password.length > 0;

    const approve = async () => {
        const typed = password;
        setPassword(''); // the password is never kept in the page longer than the click
        await onApprove(typed);
    };

    return (
        <section
            aria-label="Order approval"
            className="mb-3 rounded-2xl border border-amber-300/70 bg-white p-4 shadow-sm dark:border-amber-500/30 dark:bg-gray-900"
        >
            <header className="mb-3 flex items-start gap-2">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <div>
                    <h2 className="text-sm font-semibold text-gray-900 dark:text-white">Order approval</h2>
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                        Drafted by the assistant. These values come from the system, not from the assistant&apos;s text.
                        Nothing is placed until you approve with your password.
                    </p>
                </div>
            </header>

            <dl className="mb-3 space-y-1.5 rounded-xl bg-gray-50 p-3 dark:bg-gray-950">
                <div className="flex items-center justify-between text-sm">
                    <dt className="text-gray-500 dark:text-gray-400">Action</dt>
                    <dd>
                        <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${p.side === 'BUY'
                            ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300'
                            : 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300'}`}>
                            {p.side}
                        </span>{' '}
                        <span className="font-semibold text-gray-900 dark:text-white">{p.qty} × {p.symbol}</span>
                    </dd>
                </div>
                <Row label="Order" value={`Limit, intraday (${p.productType}), ${p.exchange}`} />
                <Row label="Limit price" value={rupees(p.limitPrice)} />
                <Row label="Stop loss" value={rupees(p.stopLoss)} />
                <Row label="Take profit" value={rupees(p.takeProfit)} />
                <Row label="Order value" value={rupees(p.notional)} />
            </dl>

            {pending && (
                <>
                    <p role="timer" className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                        {expired ? 'This draft has expired.' : `Expires in ${clock(left)}`}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                        <input
                            type="password"
                            aria-label="Your password"
                            placeholder="Your password"
                            autoComplete="current-password"
                            value={password}
                            disabled={busy || expired}
                            onChange={(e) => setPassword(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && canApprove) void approve(); }}
                            className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm
                                       dark:border-gray-700 dark:bg-gray-950 dark:text-white"
                        />
                        <button
                            onClick={() => void approve()}
                            disabled={!canApprove}
                            className="rounded-lg bg-amber-600 px-3 py-2 text-sm font-medium text-white transition
                                       hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            Approve and place order
                        </button>
                        <button
                            onClick={onReject}
                            disabled={busy}
                            className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700
                                       transition hover:bg-gray-100 disabled:opacity-50 dark:border-gray-700
                                       dark:text-gray-300 dark:hover:bg-gray-800"
                        >
                            Reject
                        </button>
                    </div>
                </>
            )}

            {IN_FLIGHT.includes(p.status) && (
                <p role="status" className="text-sm text-gray-700 dark:text-gray-300">Placing the order…</p>
            )}

            {FINAL_TEXT[p.status] && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-gray-800 dark:text-gray-200">
                        <span className="font-semibold">{FINAL_TEXT[p.status]}</span>
                        {p.resultMessage ? ` ${p.resultMessage}` : ''}
                        {p.status === 'DONE' && (
                            <>{' '}<a href="/trades" className="text-brand-600 underline">View your trades</a></>
                        )}
                    </p>
                    <button onClick={onDismiss} className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs
                                                           font-medium text-gray-700 dark:border-gray-700 dark:text-gray-300">
                        Dismiss
                    </button>
                </div>
            )}

            {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{error}</p>}
        </section>
    );
}