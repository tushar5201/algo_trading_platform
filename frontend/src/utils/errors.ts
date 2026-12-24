import axios from 'axios';

/**
 * The message the server sent for a failed request, or `fallback` when there is none
 * (no response, a network error, or any error that is not from axios).
 */
export function errorMessage(e: unknown, fallback: string): string {
    if (axios.isAxiosError(e)) {
        const message = e.response?.data?.message;
        if (typeof message === 'string' && message.length > 0) return message;
    }
    return fallback;
}