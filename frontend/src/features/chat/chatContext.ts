import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import type { ChatStore } from './store';

type State = ReturnType<ChatStore['getState']>;
export const ChatContext = createContext<ChatStore | null>(null);

export function useChat<T>(selector: (s: State) => T): T {
    const store = useContext(ChatContext);
    if (!store) throw new Error('useChat must be used inside <ChatContext.Provider>');
    return useStore(store, selector);
}
