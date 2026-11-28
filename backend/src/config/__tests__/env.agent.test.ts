
import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

describe("config/env: chat settings", () => {
    const ORIGINAL_ENV = process.env;
    const base = () => ({
        JWT_SECRET: "a".repeat(32), MONGO_URI: "mongodb://localhost:27017/db", AES_SECRET_KEY: "b".repeat(32),
    });
    beforeEach(() => { jest.resetModules(); process.env = { ...ORIGINAL_ENV }; });
    afterAll(() => { process.env = ORIGINAL_ENV; });

    it("chat settings are optional: unset means no agent, chat enabled flag defaults to true", () => {
        process.env = base() as any;
        const { env } = require("../env");
        expect(env.AGENT_URL).toBeUndefined();
        expect(env.AGENT_INTERNAL_KEY).toBeUndefined();
        expect(env.CHAT_ENABLED).toBe(true);
    });

    it("reads AGENT_URL, AGENT_INTERNAL_KEY and CHAT_ENABLED=false", () => {
        process.env = { ...base(), AGENT_URL: "http://agent:8000", AGENT_INTERNAL_KEY: "k".repeat(48), CHAT_ENABLED: "false" } as any;
        const { env } = require("../env");
        expect(env.AGENT_URL).toBe("http://agent:8000");
        expect(env.AGENT_INTERNAL_KEY).toBe("k".repeat(48));
        expect(env.CHAT_ENABLED).toBe(false);
    });

    it.each([
        ["a short internal key", { AGENT_INTERNAL_KEY: "short" }],
        ["a malformed AGENT_URL", { AGENT_URL: "not a url" }],
        ["CHAT_ENABLED that is not true/false", { CHAT_ENABLED: "yes" }],
    ])("exits the process on %s", (_name, extra) => {
        process.env = { ...base(), ...extra } as any;
        const exitSpy = jest.spyOn(process, "exit").mockImplementation(((_c?: number) => {
            throw new Error("process.exit called");
        }) as never);
        jest.spyOn(console, "log").mockImplementation(() => undefined);
        expect(() => require("../env")).toThrow("process.exit called");
        expect(exitSpy).toHaveBeenCalledWith(1);
        exitSpy.mockRestore();
    });
});

