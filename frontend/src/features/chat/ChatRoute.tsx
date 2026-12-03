import { lazy, Suspense } from 'react';

// The chat page pulls in the markdown renderer (~180 KB). Load it only when /chat is opened.
const ChatPage = lazy(() => import('./ChatPage'));

export default function ChatRoute() {
    return (
        <Suspense fallback={<div className="p-6 text-sm text-gray-500">Loading assistant…</div>}>
            <ChatPage />
        </Suspense>
    );
}
