import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { now } from "../src/clock.js";
import { AuditLog, Job, Rfq, Supplier } from "../src/models.js";
import { auth, auditCount, invite, mkRfq, mkSupplier, resetClock, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown); beforeEach(resetClock);
const neg = (id: unknown, body: unknown, h = auth("buyer")) => request(app).post(`/api/rfqs/${id}/negotiate`).set(h).send(body as object);
const future = () => new Date(now().getTime() + 3 * 864e5).toISOString();
const mk = async (status = "closed") => {
  const [A, B, C] = [await mkSupplier("active"), await mkSupplier("active"), await mkSupplier("approved")];
  return { A, B, C, r: await mkRfq({ status, bidList: invite(A, B, C), round: 1 }) };
};

describe("Q5 negotiation (closed -> open)", () => {
  it("opens round 2 for the chosen suppliers only", async () => {
    const { A, B, r } = await mk();
    const before = await auditCount(r._id);
    const dl = future();
    const res = await neg(r._id, { supplierIds: [String(A._id), String(B._id)], deadlineAt: dl });
    expect(res.status).toBe(200);
    const d = (await Rfq.findById(r._id).lean())!;
    expect(d.status).toBe("open"); expect(d.round).toBe(2);
    expect(d.roundSupplierIds.map(String).sort()).toEqual([String(A._id), String(B._id)].sort());
    expect(d.deadlineAt!.toISOString()).toBe(dl);
    const js = await Job.find({ "payload.rfqId": String(r._id) }).lean();
    expect(js.filter((j) => j.type === "close_rfq")).toHaveLength(1);
    expect(js.find((j) => j.type === "close_rfq")!.runAt.toISOString()).toBe(dl);
    expect(js.filter((j) => j.type === "send_email")).toHaveLength(2);
    expect(await auditCount(r._id)).toBe(before + 1);
    expect((await AuditLog.findOne({ action: "rfq.negotiate", "entity.id": String(r._id) }).lean())!.before).toEqual({ status: "closed" });
  });
  it("guards: empty list, outsider, past deadline, not closed, wrong role", async () => {
    const { A, r } = await mk(); const out = await mkSupplier("active");
    expect((await neg(r._id, { supplierIds: [], deadlineAt: future() })).status).toBe(400);
    expect((await neg(r._id, { supplierIds: [String(out._id)], deadlineAt: future() })).status).toBe(422);
    expect((await neg(r._id, { supplierIds: [String(A._id)], deadlineAt: new Date(now().getTime() - 1000).toISOString() })).status).toBe(422);
    expect((await neg(r._id, { supplierIds: [String(A._id)], deadlineAt: future() }, auth("manager"))).status).toBe(403);
    expect((await Rfq.findById(r._id).lean())!.status).toBe("closed");
    const o = await mk("open");
    const res = await neg(o.r._id, { supplierIds: [String(o.A._id)], deadlineAt: future() });
    expect(res.status).toBe(409); expect(res.body.error).toBe("ILLEGAL_TRANSITION");
    expect(await Job.countDocuments({ "payload.rfqId": String(r._id) })).toBe(0);
  });
  it("supplier blocked after bid-listing: 422 SUPPLIER_NOT_ELIGIBLE, no state change, no audit", async () => {
    const { A, B, r } = await mk();
    await Supplier.updateOne({ _id: B._id }, { state: "blocked", previousState: "active" });
    const before = await auditCount(r._id);
    const res = await neg(r._id, { supplierIds: [String(A._id), String(B._id)], deadlineAt: future() });
    expect(res.status).toBe(422); expect(res.body.error).toBe("SUPPLIER_NOT_ELIGIBLE");
    expect((await Rfq.findById(r._id).lean())!.status).toBe("closed");
    expect(await auditCount(r._id)).toBe(before);
  });
});
