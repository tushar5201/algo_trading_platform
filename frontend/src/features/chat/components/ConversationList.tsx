import clsx from 'clsx';
import { Plus, Trash2 } from 'lucide-react';
import { useChat } from '../chatContext';

export default function ConversationList({ open, onClose }: { open: boolean; onClose: () => void }) {
    const conversations = useChat((s) => s.conversations);
    const activeId = useChat((s) => s.activeId);
    const streaming = useChat((s) => s.streaming);
    const newChat = useChat((s) => s.newChat);
    const selectChat = useChat((s) => s.selectChat);
    const deleteChat = useChat((s) => s.deleteChat);
    const dismiss = () => {
        if (window.innerWidth < 768) onClose();
    };

    if (!open) return null;
    return (
        <>
            <div className="absolute inset-0 z-20 bg-black/30 md:hidden" onClick={onClose} aria-hidden />
            <aside
                aria-label="Conversations"
                className="absolute inset-y-0 left-0 z-30 flex w-64 flex-col border-r border-gray-200 bg-white p-3
                           md:static md:z-auto dark:border-gray-800 dark:bg-gray-900"
            >
                <button
                    onClick={() => {
                        newChat();
                        dismiss();
                    }}
                    disabled={streaming}
                    className="mb-3 flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm
                               font-medium text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
                >
                    <Plus className="size-4" /> New chat
                </button>
                <p className="px-2 pb-1 text-xs font-medium uppercase tracking-wider text-gray-500">Recent</p>
                <nav className="-mx-1 flex-1 space-y-0.5 overflow-y-auto px-1">
                    {conversations.map((c) => (
                        <div
                            key={c.id}
                            className={clsx(
                                'group flex items-center rounded-lg transition',
                                c.id === activeId
                                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/20 dark:text-brand-400'
                                    : 'text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800',
                            )}
                        >
                            <button
                                onClick={() => {
                                    void selectChat(c.id);
                                    dismiss();
                                }}
                                className="min-w-0 flex-1 truncate px-3 py-2 text-left text-sm"
                            >
                                {c.title}
                            </button>
                            <button
                                aria-label={`Delete ${c.title}`}
                                onClick={() => deleteChat(c.id)}
                                className="mr-1 rounded-md p-1.5 text-gray-400 opacity-0 transition hover:text-red-500
                                           focus:opacity-100 group-hover:opacity-100"
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                    ))}
                    {conversations.length === 0 && <p className="px-3 py-2 text-sm text-gray-500">No chats yet</p>}
                </nav>
            </aside>
        </>
    );
}
