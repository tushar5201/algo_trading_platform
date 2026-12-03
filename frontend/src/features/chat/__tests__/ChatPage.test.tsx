import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ChatPage from '../ChatPage';
import { useAuthStore } from '../../../store/authStore';

const userA = { id: 'u-aaa', name: 'Alice', email: 'a@x.io', role: 'user' as const, status: 'APPROVED' as const, autoTrading: false, assignedStrategies: [] };
const userB = { ...userA, id: 'u-bbb', name: 'Bob', email: 'b@x.io' };

function sseResponse(events: [string, unknown][]) {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
        start(c) {
            for (const [e, d] of events) c.enqueue(enc.encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`));
            c.close();
        },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}
const DONE: [string, unknown] = ['done', { conversation_id: 'x', disclaimer: 'Explains data only.' }];

const fetchMock = vi.fn();
beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    useAuthStore.setState({ token: 'jwt-token-aaa', user: userA });
});
afterEach(() => vi.unstubAllGlobals());

const type = async (text: string) => {
    await userEvent.type(screen.getByLabelText('Message'), text);
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
};

describe('Trade-net chat page', () => {
    it('streams an answer with a tool chip, calls /api/chat with the user Bearer token, shows the disclaimer', async () => {
        fetchMock.mockResolvedValueOnce(sseResponse([
            ['tool_start', { name: 'trading_get_pnl_summary', args: '{}' }],
            ['tool_end', { name: 'trading_get_pnl_summary', ok: true }],
            ['token', { text: 'Your total P&L is **₹1,200**.' }],
            DONE,
        ]));
        render(<ChatPage />);
        await type('How is my P&L?');

        expect(await screen.findByText('₹1,200')).toBeInTheDocument();
        expect(screen.getByText('₹1,200').tagName).toBe('STRONG');
        const chip = screen.getByTestId('tool-chip');
        expect(chip).toHaveTextContent('get_pnl_summary');
        expect(chip).toHaveTextContent('ok');
        expect(await screen.findByText('Explains data only.')).toBeInTheDocument();

        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe('/api/chat');
        expect(init.headers).toMatchObject({ Authorization: 'Bearer jwt-token-aaa', 'Content-Type': 'application/json' });
        const body = JSON.parse(init.body);
        expect(body.message).toBe('How is my P&L?');
        expect(body.conversationId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    });

    it("shows the backend's { message } error and does not list a chat the server rejected", async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'You are sending messages too fast.' }), { status: 429 }));
        render(<ChatPage />);
        await type('hi');
        expect(await screen.findByRole('alert')).toHaveTextContent('too fast');
        expect(screen.getByRole('navigation')).toHaveTextContent('No chats yet');
        expect(JSON.parse(localStorage.getItem('chat.conversations.u-aaa') ?? '[]')).toEqual([]);
    });

    it('also understands the agent-style { detail } error', async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'Daily chat limit reached.' }), { status: 429 }));
        render(<ChatPage />);
        await type('hi');
        expect(await screen.findByRole('alert')).toHaveTextContent('Daily chat limit reached.');
    });

    it('logs the user out on HTTP 401 (expired token)', async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }));
        render(<ChatPage />);
        await type('hi');
        await waitFor(() => expect(useAuthStore.getState().user).toBeNull());
        expect(useAuthStore.getState().token).toBeNull();
    });

    it('each account has its own conversation list in the same browser', async () => {
        fetchMock.mockResolvedValueOnce(sseResponse([['token', { text: 'Done' }], DONE]));
        const first = render(<ChatPage />);
        await type('alice secret question');
        await screen.findByText('Done');
        expect(screen.getByRole('navigation')).toHaveTextContent('alice secret question');
        first.unmount();

        useAuthStore.setState({ token: 'jwt-token-bbb', user: userB });
        render(<ChatPage />);
        expect(screen.getByRole('navigation')).toHaveTextContent('No chats yet');
        expect(screen.getByRole('navigation')).not.toHaveTextContent('alice secret question');
    });

    it('reloads a past conversation from /api/chat/:id/history, and explains an empty history', async () => {
        localStorage.setItem('chat.conversations.u-aaa', JSON.stringify([
            { id: 'abc123', title: 'old chat', updatedAt: 2 },
            { id: 'gone99', title: 'lost chat', updatedAt: 1 },
        ]));
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{ role: 'user', text: 'old q' }, { role: 'assistant', text: 'old a' }] })));
        render(<ChatPage />);
        const nav = within(screen.getByRole('navigation'));
        await userEvent.click(nav.getByRole('button', { name: 'old chat' }));
        expect(await screen.findByText('old a')).toBeInTheDocument();
        expect(fetchMock.mock.calls[0]![0]).toBe('/api/chat/abc123/history');
        expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ Authorization: 'Bearer jwt-token-aaa' });

        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ messages: [] })));
        await userEvent.click(nav.getByRole('button', { name: 'lost chat' }));
        expect(await screen.findByText(/not on the server/i)).toBeInTheDocument();
    });

    it('renders GFM tables but never executes raw HTML from the model', async () => {
        fetchMock.mockResolvedValueOnce(sseResponse([
            ['token', { text: '<img src=x onerror="alert(1)">\n\n| Tool | Result |\n|---|---|\n| pnl | 14 |' }],
            DONE,
        ]));
        const { container } = render(<ChatPage />);
        await type('table');
        expect(await screen.findByRole('table')).toBeInTheDocument();
        expect(screen.getByRole('cell', { name: '14' })).toBeInTheDocument();
        expect(container.querySelector('img')).toBeNull();
    });

    it('suggestion cards send their prompt; Stop keeps the partial text without an error', async () => {
        fetchMock.mockResolvedValueOnce(sseResponse([['token', { text: 'ok' }], DONE]));
        render(<ChatPage />);
        await userEvent.click(screen.getByRole('button', { name: /risk limits/i }));
        await screen.findByText('ok');
        expect(JSON.parse(fetchMock.mock.calls[0]![1].body).message).toMatch(/risk limits/i);

        const enc = new TextEncoder();
        let ctrl!: ReadableStreamDefaultController<Uint8Array>;
        fetchMock.mockImplementationOnce((_u: string, init: RequestInit) => {
            const body = new ReadableStream<Uint8Array>({ start: (c) => (ctrl = c) });
            init.signal!.addEventListener('abort', () => ctrl.error(new DOMException('aborted', 'AbortError')));
            ctrl.enqueue(enc.encode('event: token\ndata: {"text":"partial"}\n\n'));
            return Promise.resolve(new Response(body));
        });
        await type('long one');
        await screen.findByText('partial');
        await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());
        expect(screen.getByText('partial')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});
