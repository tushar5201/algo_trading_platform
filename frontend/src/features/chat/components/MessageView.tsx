import { useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import clsx from 'clsx';
import { Check, Copy, Sparkles } from 'lucide-react';
import type { Message, ToolCall } from '../store';

const label = (name: string) => name.replace(/^[a-z0-9]+_/, '');

function useCopy() {
    const [done, setDone] = useState(false);
    const copy = (text: string) => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
    };
    return { done, copy };
}

function ToolChip({ tool }: { tool: ToolCall }) {
    return (
        <span
            title={tool.args}
            data-testid="tool-chip"
            className="inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-3 py-1
                       font-mono text-xs text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300"
        >
            <span
                aria-hidden
                className={clsx(
                    'size-1.5 rounded-full',
                    tool.status === 'running' && 'animate-pulse bg-amber-400',
                    tool.status === 'ok' && 'bg-emerald-500',
                    tool.status === 'failed' && 'bg-red-500',
                )}
            />
            {label(tool.name)}
            <span className="sr-only">{tool.status}</span>
        </span>
    );
}

function Pre({ children }: { children?: ReactNode }) {
    const ref = useRef<HTMLPreElement>(null);
    const { done, copy } = useCopy();
    return (
        <div className="group/code relative my-3">
            <button
                aria-label="Copy code"
                onClick={() => copy(ref.current?.textContent ?? '')}
                className="absolute right-2 top-2 rounded-lg border border-gray-200 bg-white p-1.5 opacity-0 transition
                           focus:opacity-100 group-hover/code:opacity-100 dark:border-gray-700 dark:bg-gray-900"
            >
                {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            </button>
            <pre ref={ref}>{children}</pre>
        </div>
    );
}

export default function MessageView({ message }: { message: Message }) {
    const { done, copy } = useCopy();

    if (message.role === 'user') {
        return (
            <div className="chat-rise flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-600 px-4 py-2.5
                                text-[15px] leading-relaxed text-white shadow-sm">
                    {message.text}
                </div>
            </div>
        );
    }

    const thinking = message.pending && !message.text && message.tools.length === 0;
    return (
        <div className="chat-rise group flex items-start gap-3">
            <div className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br
                            from-brand-500 to-brand-700 text-white shadow-sm">
                <Sparkles className="size-4" />
            </div>
            <div className="min-w-0 flex-1 text-gray-900 dark:text-gray-100">
                {message.tools.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                        {message.tools.map((t, i) => (
                            <ToolChip key={i} tool={t} />
                        ))}
                    </div>
                )}
                {thinking && (
                    <div className="flex gap-1.5 pt-3" role="status" aria-label="Thinking">
                        <i className="size-1.5 animate-pulse rounded-full bg-gray-400" />
                        <i className="size-1.5 animate-pulse rounded-full bg-gray-400 [animation-delay:150ms]" />
                        <i className="size-1.5 animate-pulse rounded-full bg-gray-400 [animation-delay:300ms]" />
                    </div>
                )}
                {message.text && (
                    <div className="chat-md">
                        <Markdown remarkPlugins={[remarkGfm]} components={{ pre: Pre }}>
                            {message.text}
                        </Markdown>
                    </div>
                )}
                {!message.pending && message.text && (
                    <button
                        aria-label="Copy message"
                        onClick={() => copy(message.text)}
                        className="mt-1 rounded-lg p-1.5 text-gray-400 opacity-0 transition hover:bg-gray-100
                                   focus:opacity-100 group-hover:opacity-100 dark:hover:bg-gray-800"
                    >
                        {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    </button>
                )}
            </div>
        </div>
    );
}
