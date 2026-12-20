import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { approveAward } from "../src/awards.js";
import { transition } from "../src/stateMachine.js";
import { Supplier } from "../src/models.js";
import { auth, auditCount, mkSupplier, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown);
const manager = { id: "m1", role: "manager" as const };
const system = { id: "system", role: "system" as const };
const STATES = ["candidate", "approved", "active", "blocked"];
const LEGAL = new Set(["candidate>approved", "approved>active", "candidate>blocked", "approved>blocked", "active>blocked", "blocked>approved"]);
const actorFor = (from: string, to: string) => (to === "active" && from !== "blocked" ? system : manager);
const state = async (id: unknown) => (await Supplier.findById(id).lean())!;

describe("SM1 legal moves write audit", () => {
  it("candidate>approved, approved>active (award), any>blocked", async () => {
    const s = await mkSupplier("candidate");
    await transition(s.id, "approved", manager);
    expect((await state(s._id)).state).toBe("approved");
    await approveAward([s.id]);
    expect((await state(s._id)).state).toBe("active");
    await transition(s.id, "blocked", manager);
    expect((await state(s._id)).state).toBe("blocked");
    expect(await auditCount(s._id)).toBe(3);
    for (const from of ["candidate", "approved"]) {
      const o = await mkSupplier(from);
      await transition(o.id, "blocked", manager);
      expect((await state(o._id)).previousState).toBe(from);
    }
  });
});

describe("SM2 every illegal pair is 409 naming from and to", () => {
  for (const from of STATES) for (const to of STATES) {
    if (LEGAL.has(`${from}>${to}`) || (from === "blocked" && to === "approved")) continue;
    it(`${from} > ${to}`, async () => {
      const s = await mkSupplier(from, from === "blocked" ? "approved" : undefined);
      await expect(transition(s.id, to as any, actorFor(from, to))).rejects.toMatchObject({
        status: 409, code: "ILLEGAL_TRANSITION", message: expect.stringContaining(`${from} -> ${to}`) });
      expect((await state(s._id)).state).toBe(from);
      expect(await auditCount(s._id)).toBe(0);
    });
  }
});

describe("SM3/SM4 unblock only to previousState", () => {
  it("returns to previous state and clears previousState", async () => {
    const s = await mkSupplier("blocked", "active");
    await transition(s.id, "active", manager);
    const d = await state(s._id);
    expect(d.state).toBe("active"); expect(d.previousState ?? null).toBeNull();
  });
  it("other target is 409", async () => {
    const s = await mkSupplier("blocked", "approved");
    for (const to of ["candidate", "active"] as const)
      await expect(transition(s.id, to, manager)).rejects.toMatchObject({ status: 409 });
  });
});

describe("SM5 roles are checked first", () => {
  it("buyer and supplier get 403 even for an illegal move; manager cannot do approved>active", async () => {
    const s = await mkSupplier("candidate");
    for (const h of [auth("buyer"), auth("supplier", String(s._id))])
      for (const to of ["approved", "active", "blocked"])
        expect((await request(app).post(`/api/suppliers/${s._id}/transition`).set(h).send({ to })).status).toBe(403);
    const a = await mkSupplier("approved");
    await expect(transition(a.id, "active", manager)).rejects.toMatchObject({ status: 403 });
    await expect(transition(a.id, "active", { id: "b", role: "buyer" } as any)).rejects.toMatchObject({ status: 403 });
    expect((await state(a._id)).state).toBe("approved");
    const res = await request(app).post(`/api/suppliers/${s._id}/transition`).set(auth("manager")).send({ to: "active" });
    expect(res.status).toBe(403);
  });
  it("manager over HTTP: legal 200, illegal 409", async () => {
    const s = await mkSupplier("candidate");
    expect((await request(app).post(`/api/suppliers/${s._id}/transition`).set(auth("manager")).send({ to: "approved" })).status).toBe(200);
    const r = await request(app).post(`/api/suppliers/${s._id}/transition`).set(auth("manager")).send({ to: "approved" });
    expect(r.status).toBe(409); expect(r.body.error).toBe("ILLEGAL_TRANSITION");
  });
});

describe("SM6 concurrency", () => {
  it("two identical moves at once: one wins, one 409, one audit entry", async () => {
    for (let i = 0; i < 5; i++) {
      const s = await mkSupplier("candidate");
      const r = await Promise.allSettled([transition(s.id, "approved", manager), transition(s.id, "approved", manager)]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      const bad = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
      expect(bad.reason.status).toBe(409);
      expect(await auditCount(s._id)).toBe(1);
    }
  });
});

describe("SM7 generic update cannot touch state", () => {
  it("state and previousState in body are ignored", async () => {
    const s = await mkSupplier("candidate");
    const r = await request(app).patch(`/api/suppliers/${s._id}`).set(auth("buyer"))
      .send({ name: "Renamed Co", state: "active", previousState: "approved" });
    expect(r.status).toBe(200);
    const d = await state(s._id);
    expect(d.state).toBe("candidate"); expect(d.previousState ?? null).toBeNull(); expect(d.name).toBe("Renamed Co");
  });
});
