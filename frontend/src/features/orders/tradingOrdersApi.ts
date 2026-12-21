import { tradingChatApi } from '../chat/tradingChatApi';
import type { OrdersApi } from './ordersApi';

/** Same login as the chat: the Bearer token of the signed-in user, logout on 401. */
export const tradingOrdersApi: OrdersApi = {
    base: '/api/proposals',
    getHeaders: tradingChatApi.getHeaders,
    onUnauthorized: tradingChatApi.onUnauthorized,
};