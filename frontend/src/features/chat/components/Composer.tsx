import { useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Square } from 'lucide-react';

interface Props {
    streaming: boolean;
    onSend: (text: string) => void;
    onStop: () => void;
    maxLength?: number;
}

export default function Composer({ streaming, onSend, onStop, maxLength = 2000 }: Props) {
    const [text, setText] = useState('');
    const ref = useRef<HTMLTextAreaElement>(null);

    const submit = () => {
        if (!text.trim() || streaming) return;
        onSend(text);
        setText('');
        if (ref.current) ref.current.style.height = 'auto';
    };
    const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
        }
    };

    return (
        <div className="flex items-end gap-2 rounded-2xl border border-gray-200 bg-white p-2 pl-4 shadow-sm
                        transition focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-500/20
                        dark:border-gray-700 dark:bg-gray-900">
            <textarea
                ref={ref}
                aria-label="Message"
                rows={1}
                value={text}
                maxLength={maxLength}
                placeholder="Ask about your trades, P&L or risk limits…"
                onChange={(e) => {
                    setText(e.target.value);
                    e.target.style.height = 'auto';
                    e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
                }}
                onKeyDown={onKey}
                className="max-h-40 min-h-10 flex-1 resize-none border-0 bg-transparent py-2 text-[15px] text-gray-900
                           outline-none placeholder:text-gray-400 focus:ring-0 dark:text-gray-100"
            />
            {streaming ? (
                <button
                    aria-label="Stop"
                    onClick={onStop}
                    className="grid size-10 shrink-0 place-items-center rounded-xl bg-gray-900 text-white
                               transition hover:bg-gray-700 dark:bg-gray-100 dark:text-gray-900"
                >
                    <Square className="size-4 fill-current" />
                </button>
            ) : (
                <button
                    aria-label="Send"
                    onClick={submit}
                    disabled={!text.trim()}
                    className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-600 text-white shadow-sm
                               transition hover:bg-brand-700 disabled:opacity-40"
                >
                    <ArrowUp className="size-5" />
                </button>
            )}
        </div>
    );
}
