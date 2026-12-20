import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { AuditLog, Quote, QuoteVersion, Rfq } from "../src/models.js";
import { auth, auditCount, invite, mkRfq, mkSupplier, resetClock, setNow, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown); beforeEach(resetClock);
const body = (price = 10) => ({ currency: "EUR", lines: [{ lineId: "L1", unitPrice: price, leadTimeDays: 14, note: "n" }], note: "hi" });
// "L1" in a test body stands for the RFQ's real part id.
const submit = async (rfqId: unknown, sup: any, b: any = body()) => {
  const pid = String((await Rfq.findById(rfqId).lean())?.parts[0]?.partId);
  const lines = b.lines?.map?.((l: any) => (l.lineId === "L1" ? { ...l, lineId: pid } : l));
  return request(app).post(`/api/me/rfqs/${rfqId}/quote`).set(auth("supplier", String(sup._id))).send(lines ? { ...b, lines } : b);
};
const mk = async (over: Record<string, unknown> = {}) => {
  const A = await mkSupplier("active"), B = await mkSupplier("active");
  return { A, B, r: await mkRfq({ status: "open", bidList: invite(A, B), round: 1, ...over }) };
};

describe("Q1 versions", () => {
  it("submit and revise twice: 3 versions, currentVersion 3, earlier unchanged, one audit each", async () => {
    const { A, r } = await mk();
    const res1 = await submit(r._id, A, body(10));
    expect(res1.status).toBe(201); expect(res1.body).toEqual({ version: 1, status: "submitted" });
    const q = (await Quote.findOne({ rfqId: r._id, supplierId: A._id }).lean())!;
    const v1 = (await QuoteVersion.findOne({ quoteId: q._id, version: 1 }).lean())!;
    const audits = await AuditLog.countDocuments({ action: "quote.submit" });
    expect((await submit(r._id, A, body(11))).body.version).toBe(2);
    expect((await submit(r._id, A, body(12))).body.version).toBe(3);
    expect(await AuditLog.countDocuments({ action: "quote.submit" })).toBe(audits + 2);
    expect((await Quote.findById(q._id).lean())!.currentVersion).toBe(3);
    expect(await QuoteVersion.countDocuments({ quoteId: q._id })).toBe(3);
    expect(await QuoteVersion.findOne({ quoteId: q._id, version: 1 }).lean()).toEqual(v1);
    expect(await Quote.countDocuments({ rfqId: r._id, supplierId: A._id })).toBe(1);
  });
  it("one quote row per rfq+supplier (unique index)", async () => {
    const { A, r } = await mk();
    await Quote.syncIndexes(); await Quote.create({ rfqId: r._id, supplierId: A._id });
    await expect(Quote.create({ rfqId: r._id, supplierId: A._id })).rejects.toThrow(/duplicate|E11000/);
  });
  it("body is strict, supplierId in body ignored, only supplier role", async () => {
    const { A, B, r } = await mk();
    for (const b of [{ ...body(), extra: 1 }, { currency: "EUR", lines: [{ lineId: "L1", unitPrice: -1 }] }, { currency: "EUR" },
      { currency: "EUR", lines: [{ lineId: "L1", unitPrice: 1, leadTimeDays: 1.5 }] }])
      expect((await submit(r._id, A, b)).status).toBe(400);
    expect(await Quote.countDocuments({ rfqId: r._id })).toBe(0);
    await submit(r._id, A, { ...body(), supplierId: String(B._id) });
    expect(await Quote.countDocuments({ rfqId: r._id, supplierId: A._id })).toBe(1);
    expect(await Quote.countDocuments({ rfqId: r._id, supplierId: B._id })).toBe(0);
    expect((await request(app).post(`/api/me/rfqs/${r._id}/quote`).set(auth("buyer")).send(body())).status).toBe(403);
    const out = await mkSupplier("active");
    expect((await submit(r._id, out)).status).toBe(404);
  });
});

describe("quote line and currency validation", () => {
  it("unknown lineId, duplicate lineId and wrong currency are 422 and write nothing", async () => {
    const { A, r } = await mk();
    const pid = String(r.parts[0].partId), line = { unitPrice: 1 };
    const cases: [any, string][] = [
      [{ currency: "EUR", lines: [{ lineId: "NOPE", ...line }] }, "INVALID_LINE"],
      [{ currency: "EUR", lines: [{ lineId: pid, ...line }, { lineId: pid, ...line }] }, "INVALID_LINE"],
      [{ currency: "USD", lines: [{ lineId: pid, ...line }] }, "CURRENCY_MISMATCH"]];
    for (const [b, code] of cases) {
      const res = await submit(r._id, A, b);
      expect(res.status).toBe(422); expect(res.body.error).toBe(code);
    }
    expect(await Quote.countDocuments({ rfqId: r._id })).toBe(0);
    expect(await QuoteVersion.countDocuments({ rfqId: r._id })).toBe(0);
    expect(await auditCount(r._id)).toBe(0);
  });
});

describe("Q2 versions are immutable", () => {
  it("model-level update, replace and delete all throw; no routes", async () => {
    const { A, r } = await mk(); await submit(r._id, A);
    const v = (await QuoteVersion.findOne({ rfqId: r._id }))!;
    const f = { _id: v._id };
    await expect(QuoteVersion.updateOne(f, { $set: { round: 9 } })).rejects.toThrow(/immutable/);
    await expect(QuoteVersion.updateMany(f, { $set: { round: 9 } })).rejects.toThrow(/immutable/);
    await expect(QuoteVersion.findOneAndUpdate(f, { $set: { round: 9 } })).rejects.toThrow(/immutable/);
    await expect(QuoteVersion.replaceOne(f, { round: 9 })).rejects.toThrow(/immutable/);
    await expect(QuoteVersion.deleteOne(f)).rejects.toThrow(/immutable/);
    await expect(QuoteVersion.deleteMany(f)).rejects.toThrow(/immutable/);
    await expect(QuoteVersion.findOneAndDelete(f)).rejects.toThrow(/immutable/);
    v.note = "changed"; await expect(v.save()).rejects.toThrow(/immutable/);
    await expect(v.deleteOne()).rejects.toThrow(/immutable/);
    expect((await QuoteVersion.findById(v._id).lean())!.note).toBe("hi");
    const h = auth("supplier", String(A._id));
    for (const m of ["put", "patch", "delete"] as const)
      expect((await (request(app) as any)[m](`/api/me/quotes/${r._id}/versions/1`).set(h).send({})).status).toBe(404);
  });
});

describe("Q3/Q4/Q5 rules inside the transaction", () => {
  it("Q3 after the deadline (simulated clock) is 409 RFQ_CLOSED and writes nothing", async () => {
    const { A, r } = await mk({ deadlineAt: new Date(Date.now() + 36e5) });
    await setNow(Date.now() + 2 * 36e5);
    const res = await submit(r._id, A);
    expect(res.status).toBe(409); expect(res.body.error).toBe("RFQ_CLOSED");
    expect(await Quote.countDocuments({ rfqId: r._id })).toBe(0); expect(await auditCount(r._id)).toBe(0);
    const c = await mk({ status: "closed" });
    expect((await submit(c.r._id, c.A)).body.error).toBe("RFQ_CLOSED");
  });
  it("Q4 before open is 409 RFQ_NOT_OPEN", async () => {
    const { A, r } = await mk({ status: "bid_approved" });
    const res = await submit(r._id, A);
    expect(res.status).toBe(409); expect(res.body.error).toBe("RFQ_NOT_OPEN");
  });
  it("Q5 round 2 only for the chosen supplier", async () => {
    const { A, B, r } = await mk({ round: 2, roundSupplierIds: [] });
    await r.updateOne({ roundSupplierIds: [A._id] });
    expect((await submit(r._id, B)).status).toBe(403);
    expect((await submit(r._id, A)).status).toBe(201);
    expect((await QuoteVersion.findOne({ rfqId: r._id }).lean())!.round).toBe(2);
  });
});

describe("'none' is read-time only", () => {
  it("invitations show none until a quote exists; nothing stored", async () => {
    const { A, r } = await mk();
    const h = auth("supplier", String(A._id));
    const get = async () => (await request(app).get("/api/me/invitations").set(h)).body.find((x: any) => x.id === String(r._id));
    expect((await get()).quote).toEqual({ status: "none", currentVersion: 0 });
    expect(await Quote.countDocuments({ rfqId: r._id })).toBe(0);
    await submit(r._id, A);
    expect((await get()).quote).toEqual({ status: "submitted", currentVersion: 1 });
  });
});

describe("concurrency and negotiation", () => {
  it("concurrent double submit by one supplier gets versions 1 and 2", async () => {
    const { A, r } = await mk();
    const res = await Promise.all([submit(r._id, A, body(10)), submit(r._id, A, body(11))]);
    console.log("double submit:", res.map((x) => [x.status, x.body]));
    expect(res.map((x) => x.status)).toEqual([201, 201]);
    expect(res.map((x) => x.body.version).sort()).toEqual([1, 2]);
    const q = (await Quote.findOne({ rfqId: r._id, supplierId: A._id }).lean())!;
    expect(q.currentVersion).toBe(2);
    expect((await QuoteVersion.find({ quoteId: q._id }).lean()).map((v) => v.version).sort()).toEqual([1, 2]);
  });
  it("negotiate through the route: close locks the quote, round 2 lets the chosen supplier submit v2 (status back to submitted)", async () => {
    const { A, r } = await mk({ deadlineAt: new Date(Date.now() + 864e5) });
    await submit(r._id, A, body(10));
    await Rfq.updateOne({ _id: r._id }, { $set: { status: "closed" } });
    await Quote.updateMany({ rfqId: r._id }, { $set: { status: "locked" } });
    const dl = new Date(Date.now() + 3 * 864e5).toISOString();
    const n = await request(app).post(`/api/rfqs/${r._id}/negotiate`).set(auth("buyer")).send({ supplierIds: [String(A._id)], deadlineAt: dl });
    expect(n.status).toBe(200);
    const res = await submit(r._id, A, body(8));
    console.log("submit after negotiate:", res.status, res.body);
    expect(res.status).toBe(201); expect(res.body.version).toBe(2);
    const q = (await Quote.findOne({ rfqId: r._id, supplierId: A._id }).lean())!;
    expect(q.status).toBe("submitted"); expect(q.currentVersion).toBe(2);
  });
});

describe("eligibility at submit", () => {
  it("blocked supplier gets 403 on an open RFQ; approved supplier can still submit", async () => {
    const X = await mkSupplier("blocked", "active"), P = await mkSupplier("approved");
    const r = await mkRfq({ status: "open", bidList: invite(X, P), round: 1 });
    const res = await submit(r._id, X);
    expect(res.status).toBe(403); expect(res.body.error).toBe("FORBIDDEN");
    expect(await Quote.countDocuments({ rfqId: r._id, supplierId: X._id })).toBe(0);
    expect((await submit(r._id, P)).status).toBe(201);
  });
});
