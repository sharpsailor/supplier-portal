import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { now } from "../src/clock.js";
import { loadClockOffset } from "../src/clockAdmin.js";
import { AuditLog, Setting } from "../src/models.js";
import { tick } from "../src/scheduler.js";
import { auth, resetClock, setup, teardown } from "./helpers.js";

beforeAll(async () => { process.env.ENABLE_DEV_CLOCK = "true"; await setup(); }); afterAll(teardown); beforeEach(resetClock);
const adv = (body: unknown, h = auth("manager", undefined, "mgr1")) => request(app).post("/api/dev/clock/advance").set(h).send(body as object);

describe("D6 simulated clock", () => {
  it("manager advances: DB, memory and audit (actor + ip) all updated", async () => {
    const t0 = Date.now();
    const res = await adv({ hours: 2 });
    expect(res.status).toBe(200);
    expect((await Setting.findById("clock.offset").lean())!.value).toBe(2 * 36e5);
    expect(now().getTime() - t0).toBeGreaterThanOrEqual(2 * 36e5);
    const e = (await AuditLog.findOne({ action: "clock.advance" }).sort({ seq: -1 }).lean())!;
    expect(e.actor).toMatchObject({ id: "mgr1", role: "manager" }); expect(e.ip).toBeTruthy();
    await adv({ hours: 0.5 });
    expect((await Setting.findById("clock.offset").lean())!.value).toBe(2.5 * 36e5);
  });
  it("GET /time: staff get the simulated now, supplier 403", async () => {
    await adv({ hours: 3 });
    for (const role of ["buyer", "manager"] as const) {
      const r = await request(app).get("/api/time").set(auth(role));
      expect(r.status).toBe(200);
      expect(Object.keys(r.body)).toEqual(["now"]);
      expect(Math.abs(new Date(r.body.now).getTime() - now().getTime())).toBeLessThan(5000);
      expect(new Date(r.body.now).getTime() - Date.now()).toBeGreaterThan(2.9 * 36e5);
    }
    expect((await request(app).get("/api/time").set(auth("supplier", "5f0000000000000000000000"))).status).toBe(403);
    expect((await request(app).get("/api/time")).status).toBe(401);
  });
  it("validation and roles", async () => {
    for (const hours of [0, -1, "x", undefined]) expect((await adv({ hours })).status).toBe(400);
    expect((await adv({ hours: 1 }, auth("buyer"))).status).toBe(403);
    expect((await adv({ hours: 1 }, auth("supplier", "5f0000000000000000000000"))).status).toBe(403);
    expect(await Setting.findById("clock.offset").lean()).toBeNull();
  });
  it("refused when DEMO_MODE is off", async () => {
    process.env.DEMO_MODE = "false";
    try { expect((await adv({ hours: 1 })).status).toBe(403); } finally { process.env.DEMO_MODE = "true"; }
    expect(await Setting.findById("clock.offset").lean()).toBeNull();
  });
  it("refused unless ENABLE_DEV_CLOCK is true", async () => {
    delete process.env.ENABLE_DEV_CLOCK;
    try { expect((await adv({ hours: 1 })).status).toBe(403); } finally { process.env.ENABLE_DEV_CLOCK = "true"; }
    expect(await Setting.findById("clock.offset").lean()).toBeNull();
  });
  it("offset is loaded at boot and re-read on every tick", async () => {
    await Setting.updateOne({ _id: "clock.offset" }, { $set: { value: 5 * 36e5 } }, { upsert: true });
    await loadClockOffset();
    expect(now().getTime() - Date.now()).toBeGreaterThan(4.9 * 36e5);
    await Setting.updateOne({ _id: "clock.offset" }, { $set: { value: 0 } });
    await tick();
    expect(Math.abs(now().getTime() - Date.now())).toBeLessThan(5000);
  });
});
