import { useAuthStore } from '../../store/authStore';
import type { ChatApi } from './api';

/** Wires the chat to Trade-net's own auth: Bearer token from the auth store, logout on 401. */
export const tradingChatApi: ChatApi = {
    chatPath: '/api/chat',
    historyPath: (id) => `/api/chat/${id}/history`,
    listPath: '/api/chat/conversations',
    deletePath: (id) => `/api/chat/${id}`,
    getHeaders: (): Record<string, string> => {
        const token = useAuthStore.getState().token;
        return token ? { Authorization: `Bearer ${token}` } : {};
    },
    onUnauthorized: () => useAuthStore.getState().clearAuth(), // ProtectedRoute then redirects to /login
};
