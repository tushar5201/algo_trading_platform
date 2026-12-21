import { useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { useChat } from '../chatContext';
import Composer from './Composer';
import MessageView from './MessageView';

export interface Suggestion {
    title: string;
    hint: string;
    prompt: string;
    icon: ComponentType<{ className?: string }>;
}

/** `dock` is an optional slot right above the composer (the order approval card). */
export default function ChatPanel({ suggestions, dock }: { suggestions: Suggestion[]; dock?: ReactNode }) {
    const messages = useChat((s) => s.messages);
    const streaming = useChat((s) => s.streaming);
    const activeId = useChat((s) => s.activeId);
    const loading = useChat((s) => s.loading);
    const error = useChat((s) => s.error);
    const notice = useChat((s) => s.notice);
    const disclaimer = useChat((s) => s.disclaimer);
    const send = useChat((s) => s.send);
    const stop = useChat((s) => s.stop);
    const logRef = useRef<HTMLDivElement>(null);
    const stick = useRef(true);

    useEffect(() => {
        const el = logRef.current;
        if (el && messages.length > 0 && stick.current) el.scrollTo({ top: el.scrollHeight });
    }, [messages]);

    return (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            <div
                ref={logRef}
                onScroll={(e) => {
                    const el = e.currentTarget;
                    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                }}
                role="log"
                aria-live="polite"
                aria-label="Conversation"
                className="flex-1 overflow-y-auto px-4 pb-4 pt-6 md:px-8"
            >
                <div className="mx-auto flex max-w-3xl flex-col gap-6">
                    {messages.length === 0 && !activeId && (
                        <div className="chat-rise pt-[4vh] text-center md:pt-[7vh]">
                            <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-gradient-to-br
                                            from-brand-500 to-brand-700 text-white shadow-md">
                                <Sparkles className="size-6" />
                            </div>
                            <h1 className="text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
                                Trade assistant
                            </h1>
                            <p className="mx-auto mt-2 max-w-md text-sm text-gray-500 dark:text-gray-400">
                                Ask about your trades, P&amp;L, risk limits or broker session. It only reads your
                                data, it can never place or change an order.
                            </p>
                            <div className="mx-auto mt-8 grid max-w-2xl grid-cols-1 gap-3 text-left sm:grid-cols-2">
                                {suggestions.map((s) => (
                                    <button
                                        key={s.title}
                                        onClick={() => send(s.prompt)}
                                        className="flex flex-col items-start rounded-2xl border border-gray-200 bg-white p-4
                                                   text-left transition hover:-translate-y-0.5 hover:border-brand-400
                                                   dark:border-gray-800 dark:bg-gray-900"
                                    >
                                        <span className="mb-2 grid size-8 place-items-center rounded-lg bg-brand-50
                                                         text-brand-600 dark:bg-brand-900/30 dark:text-brand-400">
                                            <s.icon className="size-4" />
                                        </span>
                                        <span className="text-sm font-medium text-gray-900 dark:text-white">{s.title}</span>
                                        <span className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{s.hint}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    {loading && (
                        <p role="status" className="pt-10 text-center text-sm text-gray-500">
                            Loading conversation…
                        </p>
                    )}
                    {messages.map((m) => (
                        <MessageView key={m.id} message={m} />
                    ))}
                    {notice && (
                        <p className="rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-2 text-sm text-amber-800
                                      dark:border-amber-500/30 dark:bg-amber-900/10 dark:text-amber-300">
                            {notice}
                        </p>
                    )}
                    {error && (
                        <p role="alert" className="rounded-xl border border-red-300/60 bg-red-50 px-4 py-2 text-sm text-red-700
                                                   dark:border-red-500/30 dark:bg-red-900/10 dark:text-red-300">
                            {error}
                        </p>
                    )}
                </div>
            </div>
            <div className="px-4 pb-4 pt-1 md:px-8">
                <div className="mx-auto max-w-3xl">
                    {dock}
                    <Composer streaming={streaming} onSend={send} onStop={stop} />
                    <p className="mt-2 text-center text-xs text-gray-500">
                        {disclaimer ?? 'Enter to send, Shift+Enter for a new line'}
                    </p>
                </div>
            </div>
        </div>
    );
}