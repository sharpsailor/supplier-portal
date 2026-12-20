import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEYS = ["DEMO_MODE", "JWT_SECRET", "SERVICE_TOKEN"];
let saved: Record<string, string | undefined>;
beforeEach(() => { saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]])); vi.resetModules(); });
afterEach(() => { for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]); });
const load = (env: Record<string, string | undefined>) => {
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  return import("../src/config.js");
};
const strong = "a-long-random-secret-0123456789";

describe("config secrets", () => {
  it("not demo and no JWT_SECRET throws", async () => { await expect(load({ SERVICE_TOKEN: strong })).rejects.toThrow(); });
  it("not demo and no SERVICE_TOKEN throws", async () => { await expect(load({ JWT_SECRET: strong })).rejects.toThrow(); });
  it("short secret throws", async () => { await expect(load({ JWT_SECRET: "short", SERVICE_TOKEN: strong })).rejects.toThrow(); });
  it("known default throws", async () => {
    await expect(load({ JWT_SECRET: "dev-secret-change-me", SERVICE_TOKEN: strong })).rejects.toThrow();
    await expect(load({ JWT_SECRET: strong, SERVICE_TOKEN: "dev-service-token" })).rejects.toThrow();
  });
  it("empty secrets outside demo throw", async () => {
    await expect(load({ DEMO_MODE: "", JWT_SECRET: "", SERVICE_TOKEN: "" })).rejects.toThrow();
    await expect(load({ JWT_SECRET: "", SERVICE_TOKEN: strong })).rejects.toThrow();
  });
  it("empty secrets in demo use fallbacks", async () => {
    const m = await load({ DEMO_MODE: "true", JWT_SECRET: "", SERVICE_TOKEN: "" });
    expect(m.config.jwtSecret).toBe("dev-secret-change-me");
  });
  it("strong secrets load", async () => {
    const m = await load({ JWT_SECRET: strong, SERVICE_TOKEN: strong });
    expect(m.config.jwtSecret).toBe(strong); expect(m.demo).toBe(false);
  });
  it("demo mode loads with fallbacks", async () => {
    const m = await load({ DEMO_MODE: "true" });
    expect(m.demo).toBe(true); expect(m.config.jwtSecret).toBe("dev-secret-change-me"); expect(m.config.serviceToken).toBe("dev-service-token");
  });
  it("devClock needs both flags", async () => {
    const m = await load({ DEMO_MODE: "true" });
    process.env.ENABLE_DEV_CLOCK = "true"; expect(m.config.devClock).toBe(true);
    process.env.DEMO_MODE = "false"; expect(m.config.devClock).toBe(false);
    delete process.env.ENABLE_DEV_CLOCK;
  });
});
