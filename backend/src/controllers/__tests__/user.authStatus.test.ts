import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock('../../models/User');
jest.mock('../../config/redis', () => ({ redis: { setex: jest.fn(), get: jest.fn(), del: jest.fn(), ttl: jest.fn() } }));
jest.mock('../../services/audit.service', () => ({ writeAuditLog: jest.fn() }));

import { redis } from "../../config/redis";
import { getAuthStatus } from "../user.controller";

function res() {
    const r: any = { statusCode: 200, body: undefined as any };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: unknown) => { r.body = b; return r; };
    return r;
}

function stubRedis(error: string | null) {
    (redis.get as any).mockImplementation(async (key: string) =>
        key.startsWith('kotak:session:') ? 'session' : error);
    (redis.ttl as any).mockResolvedValue(600);
}

describe('getAuthStatus error handling', () => {
    beforeEach(() => { jest.clearAllMocks(); });

    it('consumes the stored error on a normal read (existing UI behaviour)', async () => {
        stubRedis('TOTP expired');
        const r = res();
        await getAuthStatus({ user: { userId: 'u1' }, query: {} } as any, r);
        expect(r.body.data.lastError).toBe('TOTP expired');
        expect(redis.del).toHaveBeenCalledWith('kotak:auth:error:u1');
    });

    it('does NOT consume the error when ?peek=true (chatbot tools)', async () => {
        stubRedis('TOTP expired');
        const r = res();
        await getAuthStatus({ user: { userId: 'u1' }, query: { peek: 'true' } } as any, r);
        expect(r.body.data.lastError).toBe('TOTP expired');
        expect(r.body.data.hasActiveSession).toBe(true);
        expect(redis.del).not.toHaveBeenCalled();
    });

    it('ignores any other peek value', async () => {
        stubRedis('boom');
        await getAuthStatus({ user: { userId: 'u1' }, query: { peek: '1' } } as any, res());
        expect(redis.del).toHaveBeenCalled();
    });
});
