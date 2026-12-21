import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { AuditLog, Quote, QuoteVersion, Rfq, User } from "../src/models.js";
import { auth, invite, mkRfq, mkSupplier, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown);
const buyer = auth("buyer"), manager = auth("manager");
const get = (p: string, h = buyer) => request(app).get(`/api${p}`).set(h);

async function quote(rfq: any, sup: any, unit: number[], status = "submitted") {
  const q = await Quote.create({ rfqId: rfq._id, supplierId: sup._id, currentVersion: 1, status });
  await QuoteVersion.create({ quoteId: q._id, rfqId: rfq._id, supplierId: sup._id, version: 1, currency: "EUR",
    lines: rfq.parts.map((p: any, i: number) => ({ lineId: String(p.partId), unitPrice: unit[i], leadTimeDays: 10 + i })) });
}

describe("UI staff routes reject suppliers", () => {
  it("supplier token is 403 on all four", async () => {
    const s = await mkSupplier("active"), r = await mkRfq(), h = auth("supplier", String(s._id));
    for (const p of ["/rfqs", `/rfqs/${r._id}`, `/rfqs/${r._id}/compare`, "/suppliers"]) expect((await get(p, h)).status, p).toBe(403);
  });
  it("no token is 401", async () => expect((await request(app).get("/api/rfqs")).status).toBe(401));
});

describe("GET /rfqs/:id", () => {
  it("returns the explicit shape", async () => {
    const s = await mkSupplier("approved");
    const r = await mkRfq({ status: "bid_approved", bidList: invite(s), approvals: { bidList: { by: "m1", at: new Date() } } });
    const res = await get(`/rfqs/${r._id}`);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["approvals", "approvedByName", "bidList", "canApprove", "canSend", "currency", "deadlineAt", "id", "number", "parts", "round", "status", "tz"]);
    expect(res.body.parts[0]).toEqual({ partId: String(r.parts[0].partId), number: expect.any(String), name: "part", qty: 1 });
    expect(Object.keys(res.body.bidList[0]).sort()).toEqual(["closedAt", "invitedAt", "name", "reminderSentAt", "state", "supplierId"]);
    expect(res.body.bidList[0]).toMatchObject({ supplierId: String(s._id), name: s.name, state: "approved" });
    expect(res.body.approvals.bidList.by).toBe("m1");
  });
  it("bad or unknown id is 404", async () => {
    expect((await get("/rfqs/nope")).status).toBe(404);
    expect((await get(`/rfqs/${new Types.ObjectId()}`)).status).toBe(404);
  });
  it("canSend / canApprove truth table", async () => {
    const creator = new Types.ObjectId(), s = await mkSupplier("approved");
    const flags = async (status: string, h: any, createdBy = creator) => {
      const r = await mkRfq({ status, createdBy, bidList: invite(s) });
      const b = (await get(`/rfqs/${r._id}`, h)).body; return [b.canSend, b.canApprove];
    };
    expect((await flags("bid_approved", buyer))).toMatchObject([true, false]);
    expect((await flags("bid_approved", manager))).toMatchObject([false, false]);
    expect((await flags("open", buyer))).toMatchObject([false, false]);
    expect((await flags("bid_pending", manager))).toMatchObject([false, true]);
    expect((await flags("bid_pending", buyer))).toMatchObject([false, false]);
    expect((await flags("bid_approved", manager))).toMatchObject([false, false]);
    expect((await flags("bid_pending", auth("manager", undefined, String(creator))))).toMatchObject([false, false]);
  });
  it("server still enforces when the flag is false", async () => {
    const creator = new Types.ObjectId(), s = await mkSupplier("approved");
    const self = auth("manager", undefined, String(creator));
    const pend = await mkRfq({ status: "bid_pending", createdBy: creator, bidList: invite(s) });
    expect((await get(`/rfqs/${pend._id}`, self)).body.canApprove).toBe(false);
    const a = await request(app).post(`/api/rfqs/${pend._id}/approve-bidlist`).set(self).send({});
    expect(a.status).toBe(403); expect(a.body.error).toBe("SELF_APPROVAL");
    expect((await get(`/rfqs/${pend._id}`, buyer)).body.canSend).toBe(false);
    expect((await request(app).post(`/api/rfqs/${pend._id}/send`).set(buyer).send({})).status).toBe(409);
    const ap = await mkRfq({ status: "bid_approved", bidList: invite(s) });
    expect((await request(app).post(`/api/rfqs/${ap._id}/send`).set(manager).send({})).status).toBe(403);
  });
});

describe("GET /rfqs", () => {
  it("shape, quotesReceived counts only currentVersion>=1, buyer sees all", async () => {
    const [a, b] = await Promise.all([mkSupplier("approved"), mkSupplier("approved")]);
    const r = await mkRfq({ status: "open", bidList: invite(a, b), approvals: { bidList: { by: "m1", at: new Date() } } });
    await quote(r, a, [1]);
    await Quote.create({ rfqId: r._id, supplierId: b._id, currentVersion: 0 });
    const empty = await mkRfq({ status: "open" });
    const res = await get("/rfqs?status=open");
    const row = res.body.find((x: any) => x.id === String(r._id));
    expect(Object.keys(row).sort()).toEqual(["approvedBy", "approvedByName", "bidListCount", "createdAt", "currency", "deadlineAt", "id", "number", "quotesReceived", "round", "status", "tz"]);
    expect(row).toMatchObject({ bidListCount: 2, quotesReceived: 1, approvedBy: "m1", status: "open" });
    expect(res.body.find((x: any) => x.id === String(empty._id)).quotesReceived).toBe(0);
    expect((await get("/rfqs?status=open", manager)).body).toHaveLength(res.body.length);
  });
  it("status filter is validated", async () => {
    expect((await get("/rfqs?status=bogus")).status).toBe(400);
    const res = await get("/rfqs?status=awarding");
    expect(res.body.every((x: any) => x.status === "awarding")).toBe(true);
  });
  it("sorted by deadline ascending, nulls last", async () => {
    const d = (n: number) => new Date(Date.UTC(2031, 0, n));
    const late = await mkRfq({ status: "awarded", deadlineAt: d(9) }), none = await mkRfq({ status: "awarded", deadlineAt: null }), early = await mkRfq({ status: "awarded", deadlineAt: d(2) });
    const ids = (await get("/rfqs?status=awarded")).body.map((x: any) => x.id);
    expect(ids).toEqual([String(early._id), String(late._id), String(none._id)]);
  });
  it("capped at 200", async () => {
    await Rfq.insertMany(Array.from({ length: 205 }, (_, i) => ({ number: `CAP-${i}`, status: "cancelled", createdBy: new Types.ObjectId() })));
    expect((await get("/rfqs?status=cancelled")).body).toHaveLength(200);
  });
});

describe("GET /rfqs/:id/compare", () => {
  it("is sealed: 409 RFQ_NOT_CLOSED with no bid data while not closed", async () => {
    const s = await mkSupplier("approved");
    for (const status of ["draft", "bid_pending", "bid_approved", "open", "cancelled"]) {
      const r = await mkRfq({ status, bidList: invite(s) });
      await quote(r, s, [7.77]);
      const res = await get(`/rfqs/${r._id}/compare`);
      expect(res.status, status).toBe(409); expect(res.body.error).toBe("RFQ_NOT_CLOSED");
      expect(JSON.stringify(res.body)).not.toMatch(/7\.77|unitPrice|suppliers/);
    }
  });
  it("200 once closed; none suppliers listed with total null; ties in lowestPerLine", async () => {
    const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(() => mkSupplier("approved")));
    const r = await mkRfq({ status: "closed", bidList: invite(a, b, c, d), parts: [{ partId: new Types.ObjectId(), qty: 10 }, { partId: new Types.ObjectId(), qty: 2 }] });
    const [l1, l2] = r.parts.map((p: any) => String(p.partId));
    await quote(r, a, [5, 9], "locked"); await quote(r, b, [5, 8]); await quote(r, c, [6, 8]);
    const res = await get(`/rfqs/${r._id}/compare`, manager);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["currency", "lines", "lowestPerLine", "round", "rfqId", "suppliers"].sort());
    expect(res.body.lines).toEqual([{ lineId: l1, partNumber: null, qty: 10 }, { lineId: l2, partNumber: null, qty: 2 }]);
    const sup = (x: any) => res.body.suppliers.find((s: any) => s.supplierId === String(x._id));
    expect(res.body.suppliers).toHaveLength(4);
    expect(sup(a)).toMatchObject({ status: "locked", currentVersion: 1, total: 68, name: a.name });
    expect(sup(a).lines).toEqual([{ lineId: l1, unitPrice: 5, leadTimeDays: 10 }, { lineId: l2, unitPrice: 9, leadTimeDays: 11 }]);
    expect(sup(b)).toMatchObject({ status: "submitted", total: 66 });
    expect(sup(d)).toEqual({ supplierId: String(d._id), name: d.name, status: "none", currentVersion: 0, lines: [], total: null });
    expect(res.body.lowestPerLine[l1].sort()).toEqual([String(a._id), String(b._id)].sort());
    expect(res.body.lowestPerLine[l2].sort()).toEqual([String(b._id), String(c._id)].sort());
    expect(res.body).not.toHaveProperty("flags");
  });
  it("uses the current version only; closing statuses allowed; 404 bad id", async () => {
    const s = await mkSupplier("approved");
    const r = await mkRfq({ status: "awarding", bidList: invite(s) });
    const q = await Quote.create({ rfqId: r._id, supplierId: s._id, currentVersion: 2, status: "locked" });
    const line = String(r.parts[0].partId);
    for (const [v, p] of [[1, 99], [2, 3]]) await QuoteVersion.create({ quoteId: q._id, rfqId: r._id, supplierId: s._id, version: v, lines: [{ lineId: line, unitPrice: p }] });
    const res = await get(`/rfqs/${r._id}/compare`);
    expect(res.status).toBe(200); expect(res.body.suppliers[0]).toMatchObject({ currentVersion: 2, total: 3 });
    await Rfq.updateOne({ _id: r._id }, { status: "awarded" }, { strict: false });
    expect((await get(`/rfqs/${r._id}/compare`)).status).toBe(200);
    expect((await get("/rfqs/nope/compare")).status).toBe(404);
  });
});

describe("GET /suppliers moves", () => {
  it("state, previousState and legal manager moves", async () => {
    const [c, a, x, bl] = await Promise.all([mkSupplier("candidate"), mkSupplier("approved"), mkSupplier("active"), mkSupplier("blocked", "approved")]);
    const rows = (await get("/suppliers")).body; const by = (s: any) => rows.find((r: any) => r._id === String(s._id));
    expect(by(c)).toMatchObject({ state: "candidate", previousState: null, moves: ["approved", "blocked"] });
    expect(by(a).moves).toEqual(["blocked"]); // approved>active belongs to the award approval
    expect(by(x).moves).toEqual(["blocked"]);
    expect(by(bl)).toMatchObject({ previousState: "approved", moves: ["approved"] });
  });
  it("an illegal move is still 409 server-side without any flag", async () => {
    const s = await mkSupplier("candidate");
    const res = await request(app).post(`/api/suppliers/${s._id}/transition`).set(manager).send({ to: "candidate" });
    expect(res.status).toBe(409); expect(res.body.error).toBe("ILLEGAL_TRANSITION");
  });
});

describe("names for ids", () => {
  it("approvedByName on list and detail; null when unknown", async () => {
    const u = await User.create({ email: "appr@x.test", name: "Ada Approver", passwordHash: "h", role: "manager" });
    const s = await mkSupplier("approved");
    const a = await mkRfq({ status: "bid_approved", bidList: invite(s), approvals: { bidList: { by: String(u._id), at: new Date() } } });
    const b = await mkRfq({ status: "bid_approved", bidList: invite(s), approvals: { bidList: { by: "m1", at: new Date() } } });
    const c = await mkRfq({ status: "draft" });
    const list = (await get("/rfqs")).body, by = (id: any) => list.find((x: any) => x.id === String(id));
    expect(by(a._id)).toMatchObject({ approvedBy: String(u._id), approvedByName: "Ada Approver" });
    expect(by(b._id)).toMatchObject({ approvedBy: "m1", approvedByName: null });
    expect(by(c._id)).toMatchObject({ approvedBy: null, approvedByName: null });
    const d = (await get(`/rfqs/${a._id}`)).body;
    expect(d.approvals.bidList).toMatchObject({ by: String(u._id), byName: "Ada Approver" });
    expect(d.approvedByName).toBe("Ada Approver");
    expect(JSON.stringify(list)).not.toMatch(/appr@x\.test|passwordHash/);
  });
  it("audit actorName: user, Scheduler, unknown", async () => {
    const u = await User.create({ email: "act@x.test", name: "Bob Actor", passwordHash: "h", role: "buyer" });
    const mk = (seq: number, actor: any) => AuditLog.create({ seq, at: new Date(), actor, action: "t", entity: { type: "x", id: "1" }, prevHash: "p", hash: `h${seq}` });
    await mk(9001, { id: String(u._id), role: "buyer" }); await mk(9002, { type: "system", id: "scheduler" }); await mk(9003, { id: "ghost" });
    const body = (await get("/audit", manager)).body, at = (seq: number) => body.find((e: any) => e.seq === seq);
    expect(at(9001)).toMatchObject({ actorName: "Bob Actor", actor: { id: String(u._id) } });
    expect(at(9002).actorName).toBe("Scheduler");
    expect(at(9003).actorName).toBeNull();
    expect(JSON.stringify(body)).not.toMatch(/act@x\.test|passwordHash/);
  });
  it("audit entityLabel: rfq, supplier, quote, clock, unknown; supplier role 403", async () => {
    const s = await mkSupplier("active"), r = await mkRfq(), q = await Quote.create({ rfqId: r._id, supplierId: s._id, currentVersion: 3 });
    const mk = (seq: number, type: string, id: string) => AuditLog.create({ seq, at: new Date(), actor: { id: "x" }, action: "t", entity: { type, id }, prevHash: "p", hash: `h${seq}` });
    await mk(9101, "rfq", String(r._id)); await mk(9102, "supplier", String(s._id)); await mk(9103, "quote", String(q._id));
    await mk(9104, "settings", "clock.offset"); await mk(9105, "rfq", String(new Types.ObjectId())); await mk(9106, "x", "1");
    const body = (await get("/audit", manager)).body, at = (seq: number) => body.find((e: any) => e.seq === seq).entityLabel;
    expect(at(9101)).toBe(r.number); expect(at(9102)).toBe(s.name); expect(at(9103)).toBe(`${s.name}, v3`);
    expect(at(9104)).toBe("Simulated clock"); expect(at(9105)).toBeNull(); expect(at(9106)).toBeNull();
    expect((await get("/audit", auth("supplier", String(s._id)))).status).toBe(403);
  });
});
