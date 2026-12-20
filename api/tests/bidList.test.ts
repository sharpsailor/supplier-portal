import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { BID_LIST_CAP } from "../src/rfqs.js";
import { Rfq, Supplier } from "../src/models.js";
import { auth, auditCount, invite, mkRfq, mkSupplier, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown);
const buyer = auth("buyer"), manager = auth("manager");
const add = (rfqId: unknown, supplierId: unknown, h = buyer) => request(app).post(`/api/rfqs/${rfqId}/bidlist`).set(h).send({ supplierId: String(supplierId) });
const post = (rfqId: unknown, p: string, h = buyer) => request(app).post(`/api/rfqs/${rfqId}/${p}`).set(h).send({});
const list = async (id: unknown) => (await Rfq.findById(id).lean())!.bidList;

describe("BL1/BL2 eligibility", () => {
  it("approved and active are accepted", async () => {
    const r = await mkRfq();
    expect((await add(r._id, (await mkSupplier("approved"))._id)).status).toBe(201);
    expect((await add(r._id, (await mkSupplier("active"))._id)).status).toBe(201);
  });
  it("candidate and blocked are 422 naming the supplier", async () => {
    const r = await mkRfq();
    for (const st of ["candidate", "blocked"]) {
      const s = await mkSupplier(st, st === "blocked" ? "approved" : undefined);
      const res = await add(r._id, s._id);
      expect(res.status).toBe(422); expect(res.body.message).toContain(s.name);
    }
    expect(await list(r._id)).toHaveLength(0);
  });
});

describe("BL6 idempotent add", () => {
  it("second add is 200 with existing entry, one entry left", async () => {
    const r = await mkRfq(); const s = await mkSupplier("approved");
    expect((await add(r._id, s._id)).status).toBe(201);
    const again = await add(r._id, s._id);
    expect(again.status).toBe(200); expect(again.body.supplierId).toBe(String(s._id));
    expect(await list(r._id)).toHaveLength(1);
  });
});

describe("cap", () => {
  it("concurrent adds: exactly the cap succeed, the rest are BID_LIST_FULL", async () => {
    expect(BID_LIST_CAP).toBe(8);
    const r = await mkRfq();
    const ss = await Promise.all(Array.from({ length: 12 }, () => mkSupplier("approved")));
    const res = await Promise.all(ss.map((s) => add(r._id, s._id)));
    expect(res.filter((x) => x.status === 201)).toHaveLength(8);
    const full = res.filter((x) => x.status === 422);
    expect(full).toHaveLength(4); expect(full[0].body.error).toBe("BID_LIST_FULL");
    expect(await list(r._id)).toHaveLength(8);
  });
  it("duplicates do not count and a full list still answers a duplicate with 200", async () => {
    const r = await mkRfq(); const ss = await Promise.all(Array.from({ length: 8 }, () => mkSupplier("active")));
    for (const s of ss) expect((await add(r._id, s._id)).status).toBe(201);
    expect((await add(r._id, ss[3]._id)).status).toBe(200);
    expect((await add(r._id, (await mkSupplier("active"))._id)).body.error).toBe("BID_LIST_FULL");
  });
});

describe("editable only in draft and bid_pending", () => {
  it("other statuses are 409", async () => {
    const s = await mkSupplier("approved");
    for (const status of ["bid_approved", "open", "closed", "awarding", "awarded", "cancelled"]) {
      const r = await mkRfq({ status });
      expect((await add(r._id, s._id)).status).toBe(409);
    }
    expect((await add((await mkRfq({ status: "bid_pending" }))._id, s._id)).status).toBe(201);
  });
  it("cancel back to draft clears the approval", async () => {
    const s = await mkSupplier("approved");
    const r = await mkRfq({ status: "bid_approved", bidList: invite(s), approvals: { bidList: { by: "m", at: new Date() } } });
    expect((await post(r._id, "cancel-approval")).status).toBe(200);
    const d = (await Rfq.findById(r._id).lean())!;
    expect(d.status).toBe("draft"); expect(d.approvals?.bidList?.by).toBeUndefined();
  });
});

describe("workflow guards", () => {
  it("draft>bid_pending needs a part and a supplier", async () => {
    const s = await mkSupplier("approved");
    expect((await post((await mkRfq({ parts: [], bidList: invite(s) }))._id, "request-approval")).status).toBe(422);
    expect((await post((await mkRfq())._id, "request-approval")).status).toBe(422);
    const ok = await mkRfq({ bidList: invite(s) });
    expect((await post(ok._id, "request-approval")).status).toBe(200);
    expect((await Rfq.findById(ok._id).lean())!.status).toBe("bid_pending");
  });
  it("BL3 supplier blocked after being added: approval rejected", async () => {
    const a = await mkSupplier("approved"), b = await mkSupplier("active");
    const r = await mkRfq({ status: "bid_pending", bidList: invite(a, b) });
    await Supplier.collection.updateOne({ _id: b._id }, { $set: { state: "blocked" } });
    const res = await post(r._id, "approve-bidlist", manager);
    expect(res.status).toBe(422); expect(res.body.message).toContain(b.name);
    expect((await Rfq.findById(r._id).lean())!.status).toBe("bid_pending");
  });
  it("manager approves a clean list and audit is written", async () => {
    const a = await mkSupplier("approved");
    const r = await mkRfq({ status: "bid_pending", bidList: invite(a) });
    expect((await post(r._id, "approve-bidlist", manager)).status).toBe(200);
    const d = (await Rfq.findById(r._id).lean())!;
    expect(d.status).toBe("bid_approved"); expect(d.approvals?.bidList?.by).toBeTruthy();
    expect(await auditCount(r._id)).toBe(1);
  });
  it("BL4 supplier blocked after approval: send rejected", async () => {
    const a = await mkSupplier("approved");
    const r = await mkRfq({ status: "bid_approved", bidList: invite(a) });
    await Supplier.collection.updateOne({ _id: a._id }, { $set: { state: "blocked" } });
    expect((await post(r._id, "send")).status).toBe(422);
    expect((await Rfq.findById(r._id).lean())!.status).toBe("bid_approved");
  });
  it("send needs a future deadline, then opens and audits", async () => {
    const a = await mkSupplier("approved");
    const past = await mkRfq({ status: "bid_approved", bidList: invite(a), deadlineAt: new Date(Date.now() - 1000) });
    expect((await post(past._id, "send")).status).toBe(422);
    const ok = await mkRfq({ status: "bid_approved", bidList: invite(a) });
    expect((await post(ok._id, "send")).status).toBe(200);
    expect((await Rfq.findById(ok._id).lean())!.status).toBe("open");
    expect(await auditCount(ok._id)).toBe(1);
  });
  it("BL5 builder cannot approve own list", async () => {
    const a = await mkSupplier("approved");
    const r = await mkRfq({ status: "bid_pending", bidList: invite(a) });
    expect((await post(r._id, "approve-bidlist", buyer)).status).toBe(403);
    const sub = "507f1f77bcf86cd799439011";
    const own = await mkRfq({ status: "bid_pending", bidList: invite(a), createdBy: sub });
    expect((await post(own._id, "approve-bidlist", auth("manager", undefined, sub))).status).toBe(403);
    expect((await Rfq.findById(own._id).lean())!.status).toBe("bid_pending");
  });
});
