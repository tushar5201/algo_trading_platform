import { useEffect, useMemo, useState } from 'react';
import { Activity, Clock, PanelLeft, ShieldCheck, TrendingUp, Wallet } from 'lucide-react';
import { useStore } from 'zustand';
import { useAuthStore } from '../../store/authStore';
import ProposalCard from '../orders/ProposalCard';
import { tradingOrdersApi } from '../orders/tradingOrdersApi';
import { useOrders } from '../orders/useOrders';
import { ChatContext } from './chatContext';
import { createChatStore, type Message } from './store';
import { tradingChatApi } from './tradingChatApi';
import ChatPanel, { type Suggestion } from './components/ChatPanel';
import ConversationList from './components/ConversationList';
import './chat.css';

const SUGGESTIONS: Suggestion[] = [
    { title: 'How is my P&L?', hint: 'Totals, win rate, best and worst trade', prompt: 'Give me a summary of my P&L.', icon: TrendingUp },
    { title: 'My latest trades', hint: 'The 5 most recent trades', prompt: 'Show my last 5 trades.', icon: Clock },
    { title: 'Broker session', hint: 'Is my Kotak login active?', prompt: 'Is my Kotak session active, and how long is left?', icon: Wallet },
    { title: 'Risk limits', hint: 'Daily loss and trade limits', prompt: 'What are my risk limits and is auto trading on?', icon: ShieldCheck },
];

/** How many times the assistant has just drafted an order. When it grows, the approval card looks for the new draft. */
const countDrafts = (messages: Message[]) =>
    messages.reduce((n, m) => n + m.tools.filter((t) => t.name.endsWith('propose_order') && t.status === 'ok').length, 0);

// A new session per user, so a card or a conversation never carries over to another account.
export default function ChatPage() {
    const userId = useAuthStore((s) => s.user?.id);
    return <ChatSession key={userId ?? 'anonymous'} userId={userId} />;
}

function ChatSession({ userId }: { userId: string | undefined }) {
    // One store per user, with a per-user storage key: accounts never share a conversation list.
    const store = useMemo(() => createChatStore(tradingChatApi, `chat.conversations.${userId ?? 'anonymous'}`), [userId]);
    const [open, setOpen] = useState(() => window.innerWidth >= 768);
    const orders = useOrders(tradingOrdersApi, useStore(store, (st) => countDrafts(st.messages)));
    useEffect(() => {
        void store.getState().sync();
    }, [store]);

    return (
        <ChatContext.Provider value={store}>
            <div className="relative flex h-full min-h-0 flex-col bg-gray-50 dark:bg-gray-950">
                <header className="flex h-14 shrink-0 items-center gap-2 border-b border-gray-200 bg-white px-3
                                   dark:border-gray-800 dark:bg-gray-900">
                    <button
                        aria-label="Toggle conversations"
                        onClick={() => setOpen((o) => !o)}
                        className="rounded-lg p-2 text-gray-600 transition hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
                    >
                        <PanelLeft className="size-4" />
                    </button>
                    <Activity className="size-4 text-brand-600" />
                    <span className="text-sm font-semibold text-gray-900 dark:text-white">Assistant</span>
                    <span
                        title={orders.enabled ? 'The assistant can draft an order. Nothing is placed until you approve it with your password.' : 'The assistant only reads your data.'}
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${orders.enabled
                            ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300'
                            : 'bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-400'}`}
                    >
                        {orders.enabled ? 'drafts orders' : 'read-only'}
                    </span>
                </header>
                <div className="relative flex min-h-0 flex-1">
                    <ConversationList open={open} onClose={() => setOpen(false)} />
                    <ChatPanel
                        suggestions={SUGGESTIONS}
                        dock={orders.proposal && (
                            <ProposalCard
                                proposal={orders.proposal}
                                busy={orders.busy}
                                error={orders.error}
                                onApprove={orders.approve}
                                onReject={() => void orders.reject()}
                                onDismiss={orders.dismiss}
                            />
                        )}
                    />
                </div>
            </div>
        </ChatContext.Provider>
    );
}