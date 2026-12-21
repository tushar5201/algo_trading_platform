import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChatPage from '../../chat/ChatPage';
import { useAuthStore } from '../../../store/authStore';
import type { Proposal } from '../ordersApi';

const user = { id: 'u-aaa', name: 'Alice', email: 'a@x.io', role: 'user' as const, status: 'APPROVED' as const, autoTrading: true, assignedStrategies: [] };

const draft = (over: Partial<Proposal> = {}): Proposal => ({
    id: 'p1', status: 'PENDING', symbol: 'TCS', side: 'BUY', qty: 5, orderType: 'LIMIT', productType: 'MIS',
    exchange: 'NSE', limitPrice: 4000, stopLoss: 3950, takeProfit: 4100, notional: 20000,
    expiresAt: new Date(Date.now() + 3 * 60_000).toISOString(), createdAt: new Date().toISOString(),
    tradeId: null, resultMessage: '', ...over,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const sse = (events: [string, unknown][]) => {
    const enc = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({
        start(c) { for (const [e, d] of events) c.enqueue(enc.encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)); c.close(); },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
};
const DONE: [string, unknown] = ['done', { conversation_id: 'x', disclaimer: 'Explains data only.' }];

interface Call { url: string; method: string; headers: Record<string, string>; body: string | null }
let calls: Call[];
let open: { proposal: Proposal | null; enabled: boolean };
let openStatus: number;
let approveReply: () => Response;
let rejectReply: () => Response;
let chatReply: () => Response;

const router = (url: string, init?: RequestInit) => {
    const call = { url, method: init?.method ?? 'GET', headers: (init?.headers ?? {}) as Record<string, string>, body: (init?.body as string) ?? null };
    calls.push(call);
    if (url === '/api/proposals/open') return Promise.resolve(openStatus === 200 ? json(200, { success: true, data: open }) : json(openStatus, { message: 'boom' }));
    if (/^\/api\/proposals\/\w+\/approve$/.test(url)) return Promise.resolve(approveReply());
    if (/^\/api\/proposals\/\w+\/reject$/.test(url)) return Promise.resolve(rejectReply());
    if (url === '/api/chat/conversations') return Promise.resolve(json(200, { conversations: [] }));
    if (url === '/api/chat') return Promise.resolve(chatReply());
    return Promise.resolve(json(404, { message: 'unexpected ' + url }));
};
const callsTo = (re: RegExp) => calls.filter((c) => re.test(c.url));

beforeEach(() => {
    calls = [];
    open = { proposal: null, enabled: true };
    openStatus = 200;
    approveReply = () => json(200, { success: true, data: { proposal: draft({ status: 'DONE', resultMessage: 'BUY 5 TCS placed, filled at 3999.', tradeId: 't1' }) } });
    rejectReply = () => json(200, { success: true, data: { proposal: draft({ status: 'REJECTED', resultMessage: 'Rejected by you' }) } });
    chatReply = () => sse([['token', { text: 'Hello' }], DONE]);
    vi.stubGlobal('fetch', router);
    useAuthStore.setState({ token: 'jwt-aaa', user });
});
afterEach(() => vi.unstubAllGlobals());

const card = () => screen.getByRole('region', { name: 'Order approval' });
const typePassword = (pw: string) => userEvent.type(screen.getByLabelText('Your password'), pw);
const approveBtn = () => screen.getByRole('button', { name: 'Approve and place order' });

describe('header badge', () => {
    it('says read-only while manual orders are off', async () => {
        open = { proposal: null, enabled: false };
        render(<ChatPage />);
        expect(await screen.findByText('read-only')).toBeInTheDocument();
    });

    it('says the assistant drafts orders when they are on', async () => {
        render(<ChatPage />);
        expect(await screen.findByText('drafts orders')).toBeInTheDocument();
    });
});

describe('the approval card shows what the backend holds', () => {
    it('is there after a reload when a draft is open, with every value and the warning', async () => {
        open.proposal = draft();
        render(<ChatPage />);
        const c = within(await screen.findByRole('region', { name: 'Order approval' }));
        expect(c.getByText('BUY')).toBeInTheDocument();
        expect(c.getByText('5 × TCS')).toBeInTheDocument();
        expect(c.getByText('Limit, intraday (MIS), NSE')).toBeInTheDocument();
        expect(c.getByText('₹4,000.00')).toBeInTheDocument();
        expect(c.getByText('₹3,950.00')).toBeInTheDocument();
        expect(c.getByText('₹4,100.00')).toBeInTheDocument();
        expect(c.getByText('₹20,000.00')).toBeInTheDocument();
        expect(c.getByText(/not from the assistant/)).toBeInTheDocument();
        expect(c.getByRole('timer')).toHaveTextContent(/Expires in [0-3]:\d\d/);
    });

    it('marks a SELL as a SELL', async () => {
        open.proposal = draft({ side: 'SELL', stopLoss: 4050, takeProfit: 3900 });
        render(<ChatPage />);
        const c = within(await screen.findByRole('region', { name: 'Order approval' }));
        expect(c.getByText('SELL').className).toMatch(/red/);
    });

    it('marks a BUY in green, not red', async () => {
        open.proposal = draft();
        render(<ChatPage />);
        const c = within(await screen.findByRole('region', { name: 'Order approval' }));
        expect(c.getByText('BUY').className).toMatch(/green/);
        expect(c.getByText('BUY').className).not.toMatch(/red/);
    });

    it('appears right after the assistant drafts an order, read from the backend', async () => {
        render(<ChatPage />);
        await screen.findByText('drafts orders');
        expect(screen.queryByRole('region', { name: 'Order approval' })).toBeNull();

        chatReply = () => {
            open = { proposal: draft(), enabled: true }; // the draft now exists in the backend
            return sse([
                ['tool_start', { name: 'trading_propose_order', args: '{}' }],
                ['tool_end', { name: 'trading_propose_order', ok: true }],
                ['token', { text: 'I made a draft. Please approve it.' }],
                DONE,
            ]);
        };
        await userEvent.type(screen.getByLabelText('Message'), 'Buy 5 TCS at 4000, SL 3950, TP 4100');
        await userEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(await screen.findByRole('region', { name: 'Order approval' })).toBeInTheDocument();
        expect(callsTo(/\/api\/proposals\/open/).length).toBeGreaterThanOrEqual(2);
    });

    it('is NOT created by what the assistant says in words', async () => {
        render(<ChatPage />);
        await screen.findByText('drafts orders');
        chatReply = () => sse([['token', { text: 'Done! I placed your order for 5 TCS.' }], DONE]);
        await userEvent.type(screen.getByLabelText('Message'), 'buy tcs');
        await userEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(await screen.findByText(/I placed your order/)).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Order approval' })).toBeNull();
        expect(callsTo(/\/approve$/)).toHaveLength(0);
    });

    it('does not break the chat when the lookup fails', async () => {
        openStatus = 500;
        render(<ChatPage />);
        await userEvent.type(await screen.findByLabelText('Message'), 'hi');
        await userEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(await screen.findByText('Hello')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Order approval' })).toBeNull();
    });

    it('is gone for the next account that signs in', async () => {
        open.proposal = draft();
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        open = { proposal: null, enabled: true };
        useAuthStore.setState({ token: 'jwt-bbb', user: { ...user, id: 'u-bbb' } });
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Order approval' })).toBeNull());
    });
});

describe('approving', () => {
    beforeEach(() => { open.proposal = draft(); });

    it('hides what is typed and does not let the browser save it as a new password', async () => {
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        expect(screen.getByLabelText('Your password')).toHaveAttribute('type', 'password');
        expect(screen.getByLabelText('Your password')).toHaveAttribute('autocomplete', 'current-password');
    });

    it('turns the button off when the time runs out, even with a password typed', async () => {
        open.proposal = draft({ expiresAt: new Date(Date.now() + 1200).toISOString() });
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await typePassword('pw');
        expect(approveBtn()).toBeEnabled();
        await waitFor(() => expect(approveBtn()).toBeDisabled(), { timeout: 4000 });
        expect(within(card()).getByRole('timer')).toHaveTextContent('This draft has expired.');
    });

    it('needs a password before the button works', async () => {
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        expect(approveBtn()).toBeDisabled();
        await typePassword('x');
        expect(approveBtn()).toBeEnabled();
    });

    it('sends only the password, as the signed-in user, to this proposal, and shows the result', async () => {
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await typePassword('my-secret-pw');
        await userEvent.click(approveBtn());

        expect(await within(card()).findByText('Order placed')).toBeInTheDocument();
        expect(within(card()).getByText(/filled at 3999/)).toBeInTheDocument();
        expect(within(card()).getByRole('link', { name: 'View your trades' })).toHaveAttribute('href', '/trades');
        const [post, ...rest] = callsTo(/\/approve$/);
        expect(rest).toHaveLength(0);
        expect(post.url).toBe('/api/proposals/p1/approve');
        expect(post.method).toBe('POST');
        expect(post.headers.Authorization).toBe('Bearer jwt-aaa');
        expect(JSON.parse(post.body ?? '{}')).toEqual({ password: 'my-secret-pw' });
        // the password is nowhere in the address and nowhere on the page
        expect(calls.some((c) => c.url.includes('my-secret-pw'))).toBe(false);
        expect(document.body.innerHTML).not.toContain('my-secret-pw');
    });

    it('with a wrong password: says so, keeps the card, and asks for the password again', async () => {
        approveReply = () => json(403, { message: 'Password is incorrect' });
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await typePassword('wrong');
        await userEvent.click(approveBtn());

        expect(await within(card()).findByRole('alert')).toHaveTextContent('Password is incorrect');
        expect(screen.getByLabelText('Your password')).toHaveValue('');
        expect(approveBtn()).toBeDisabled();
        expect(within(card()).queryByText('Order placed')).toBeNull();
        await typePassword('right');
        expect(approveBtn()).toBeEnabled();
    });

    it('with the Enter key too', async () => {
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await typePassword('pw{Enter}');
        expect(await within(card()).findByText('Order placed')).toBeInTheDocument();
    });

    it('shows a failed order as not placed, with the reason', async () => {
        approveReply = () => json(200, { success: true, data: { proposal: draft({ status: 'FAILED', resultMessage: 'Not placed (risk): daily loss limit reached.' }) } });
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await typePassword('pw');
        await userEvent.click(approveBtn());
        expect(await within(card()).findByText('Order not placed')).toBeInTheDocument();
        expect(within(card()).getByText(/daily loss limit reached/)).toBeInTheDocument();
    });

    it('logs the user out when the session has ended', async () => {
        approveReply = () => json(401, { message: 'Unauthorized' });
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await typePassword('pw');
        await userEvent.click(approveBtn());
        await waitFor(() => expect(useAuthStore.getState().token).toBeNull());
    });

    it('refuses to approve a draft that has run out of time', async () => {
        open.proposal = draft({ expiresAt: new Date(Date.now() - 1000).toISOString() });
        render(<ChatPage />);
        const c = within(await screen.findByRole('region', { name: 'Order approval' }));
        expect(c.getByRole('timer')).toHaveTextContent('This draft has expired.');
        expect(screen.getByLabelText('Your password')).toBeDisabled();
        expect(approveBtn()).toBeDisabled();
    });
});

describe('rejecting and dismissing', () => {
    it('rejects, says nothing was sent, and can be dismissed', async () => {
        open.proposal = draft();
        render(<ChatPage />);
        await screen.findByRole('region', { name: 'Order approval' });
        await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
        expect(await within(card()).findByText(/Rejected\. Nothing was sent to the broker/)).toBeInTheDocument();
        expect(callsTo(/\/reject$/)[0].url).toBe('/api/proposals/p1/reject');

        open = { proposal: null, enabled: true };
        await userEvent.click(within(card()).getByRole('button', { name: 'Dismiss' }));
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Order approval' })).toBeNull());
    });
});