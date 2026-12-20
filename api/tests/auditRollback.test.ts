import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import { now } from "../src/clock.js";
import { AuditLog, Job, Quote, QuoteVersion, Rfq } from "../src/models.js";
import { tick } from "../src/scheduler.js";
import { auth, invite, mkRfq, mkSupplier, setup, teardown } from "./helpers.js";

vi.mock("../src/audit.js", async (orig) => {
  const m = await orig<typeof import("../src/audit.js")>();
  return { ...m, append: (...a: Parameters<typeof m.append>) =>
    (globalThis as any).__failAudit ? Promise.reject(new Error("audit down")) : m.append(...a) };
});
beforeAll(setup); afterAll(teardown);

it("a failed audit write rolls back approve and send", async () => {
  const a = await mkSupplier("approved");
  const p = await mkRfq({ status: "bid_pending", bidList: invite(a) });
  const q = await mkRfq({ status: "bid_approved", bidList: invite(a) });
  (globalThis as any).__failAudit = true;
  try {
    expect((await request(app).post(`/api/rfqs/${p._id}/approve-bidlist`).set(auth("manager")).send({})).status).toBe(500);
    expect((await request(app).post(`/api/rfqs/${q._id}/send`).set(auth("buyer")).send({})).status).toBe(500);
  } finally { (globalThis as any).__failAudit = false; }
  const pd = (await Rfq.findById(p._id).lean())!;
  expect(pd.status).toBe("bid_pending"); expect(pd.approvals?.bidList?.by).toBeUndefined();
  expect((await Rfq.findById(q._id).lean())!.status).toBe("bid_approved");
  expect(await Job.countDocuments({ "payload.rfqId": String(q._id) })).toBe(0);
});

const failing = async (fn: () => Promise<unknown>) => {
  (globalThis as any).__failAudit = true;
  try { return await fn(); } finally { (globalThis as any).__failAudit = false; }
};

it("a failed audit write rolls back a quote submit", async () => {
  const a = await mkSupplier("active");
  const r = await mkRfq({ status: "open", bidList: invite(a), round: 1, deadlineAt: new Date(Date.now() + 864e5) });
  const audits = await AuditLog.countDocuments();
  const res = await failing(() => request(app).post(`/api/me/rfqs/${r._id}/quote`).set(auth("supplier", String(a._id)))
    .send({ currency: r.currency, lines: [{ lineId: String(r.parts[0].partId), unitPrice: 5 }] }));
  expect((res as any).status).toBe(500);
  expect(await Quote.countDocuments({ rfqId: r._id })).toBe(0);
  expect(await QuoteVersion.countDocuments({ rfqId: r._id })).toBe(0);
  expect(await AuditLog.countDocuments()).toBe(audits);
});

it("a failed audit write rolls back the reminder and close handlers", async () => {
  const a = await mkSupplier("active");
  const mk = (extra: object) => mkRfq({ status: "open", bidList: invite(a), round: 1, ...extra });
  const rem = await mk({ deadlineAt: new Date(now().getTime() + 864e5) });
  const cls = await mk({ deadlineAt: new Date(now().getTime() + 864e5) });
  await Job.deleteMany({});
  const jr = await Job.create({ type: "reminder", payload: { rfqId: String(rem._id) }, status: "queued", runAt: now() });
  const jc = await Job.create({ type: "close_rfq", payload: { rfqId: String(cls._id) }, status: "queued", runAt: now() });
  const audits = await AuditLog.countDocuments();
  await failing(() => tick());
  for (const j of [jr, jc]) expect((await Job.findById(j._id).lean())!.status).not.toBe("done");
  const rd = (await Rfq.findById(rem._id).lean())!;
  expect(rd.bidList[0].reminderSentAt ?? null).toBeNull();
  expect(await Job.countDocuments({ type: "send_email" })).toBe(0);
  expect((await Rfq.findById(cls._id).lean())!.status).toBe("open");
  expect(await Quote.countDocuments({ rfqId: cls._id, status: "locked" })).toBe(0);
  expect(await AuditLog.countDocuments()).toBe(audits);
});
