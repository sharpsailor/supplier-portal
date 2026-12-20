import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seed } from "../src/seed.js";
import { User } from "../src/models.js";
import { setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown);
const KEYS = ["DEMO_MODE", "BOOTSTRAP_MANAGER_EMAIL", "BOOTSTRAP_MANAGER_PASSWORD", "SEED_PASSWORD"];
beforeEach(async () => { await User.deleteMany({}); for (const k of KEYS.slice(1)) delete process.env[k]; process.env.DEMO_MODE = "true"; });
// seed reads process.env at call time, so toggling DEMO_MODE is enough.
describe("seed", () => {
  it("demo off: no users", async () => { process.env.DEMO_MODE = "false"; await seed(); expect(await User.countDocuments()).toBe(0); });
  it("demo on: six demo users", async () => { await seed(); expect(await User.countDocuments()).toBe(6); });
  it("bootstrap manager, demo off: one manager, no duplicate", async () => {
    process.env.DEMO_MODE = "false";
    process.env.BOOTSTRAP_MANAGER_EMAIL = "boss@corp.test"; process.env.BOOTSTRAP_MANAGER_PASSWORD = "a-long-random-secret-0123456789";
    await seed(); await seed();
    const us = await User.find().lean();
    expect(us).toHaveLength(1); expect(us[0]).toMatchObject({ email: "boss@corp.test", role: "manager" });
  });
});
