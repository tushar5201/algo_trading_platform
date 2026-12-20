import { describe, expect, it, jest } from "@jest/globals";

jest.mock("../../config/redis", () => ({ redis: { eval: jest.fn(), decr: jest.fn() } }));
jest.mock("../../queues", () => ({ manualOrderQueue: { add: jest.fn() } }));
jest.mock("../audit.service", () => ({ writeAuditLog: jest.fn() }));

import { hashParams } from "../orderProposal.service";

/**
 * The engine (python-engine/src/execution/manual_orders.py) recomputes this fingerprint before it
 * places an order. The two expected values below are pinned on both sides, in this file and in
 * python-engine/tests/test_manual_orders.py. If you change hashParams, change the engine too.
 */
const USER = "507f1f77bcf86cd799439011";
const base = { orderType: "LIMIT", productType: "MIS", exchange: "NSE" };

describe("hashParams: the fingerprint the engine checks", () => {
    it("gives the pinned value for a whole-number order", () => {
        expect(hashParams(USER, { ...base, symbol: "TCS", side: "BUY", qty: 5, limitPrice: 4000, stopLoss: 3950, takeProfit: 4100 }))
            .toBe("0fe58948d7006eb2ca8c811da5ccffa6d9952f6904d81af34747a8725d1e9958");
    });

    it("gives the pinned value for an order with decimals and an & in the symbol", () => {
        expect(hashParams(USER, { ...base, symbol: "M&M", side: "SELL", qty: 10, limitPrice: 3999.95, stopLoss: 4050.5, takeProfit: 3900.05 }))
            .toBe("2efaf2c1ba440e101fa734b9610b4a1d861b7416758dd90fa850d730bbe121ae");
    });

    it("changes when any field or the user changes", () => {
        const p = { ...base, symbol: "TCS", side: "BUY", qty: 5, limitPrice: 4000, stopLoss: 3950, takeProfit: 4100 };
        const h = hashParams(USER, p);
        expect(hashParams(USER, { ...p, qty: 6 })).not.toBe(h);
        expect(hashParams(USER, { ...p, stopLoss: 3949 })).not.toBe(h);
        expect(hashParams("507f1f77bcf86cd799439022", p)).not.toBe(h);
    });
});