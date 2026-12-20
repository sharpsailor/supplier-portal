import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/app.js";
import { now } from "../src/clock.js";
import { config } from "../src/config.js";
import { AuditLog, Job, Quote, Rfq } from "../src/models.js";
import { tick } from "../src/scheduler.js";
import { auth, auditCount, invite, mkRfq, mkSupplier, resetClock, setNow, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown); beforeEach(resetClock);
const buyer = auth("buyer");
const send = (id: unknown) => request(app).post(`/api/rfqs/${id}/send`).set(buyer).send({});
const HOUR = 36e5;
const open = async (hoursAhead = 7 * 24, extra: Record<string, unknown> = {}) => {
  const A = await mkSupplier("approved"), B = await mkSupplier("active");
  const r = await mkRfq({ status: "bid_approved", bidList: invite(A, B), deadlineAt: new Date(now().getTime() + hoursAhead * HOUR), tz: "Asia/Kolkata", ...extra });
  return { A, B, r };
};
const jobs = (type: string, rfqId?: unknown) => Job.find({ type, ...(rfqId && { "payload.rfqId": String(rfqId) }) }).lean();

describe("A1 send queues jobs in the same transaction", () => {
  it("one email per supplier, reminder at deadline-24h, close at deadline, one audit entry", async () => {
    const { r } = await open();
    const before = await auditCount(r._id);
    expect((await send(r._id)).status).toBe(200);
    expect((await Rfq.findById(r._id).lean())!.status).toBe("open");
    const dl = (await Rfq.findById(r._id).lean())!.deadlineAt!;
    expect(await jobs("send_email", r._id)).toHaveLength(2);
    const [rem] = await jobs("reminder", r._id), [close] = await jobs("close_rfq", r._id);
    expect(rem.runAt.getTime()).toBe(dl.getTime() - 24 * HOUR);
    expect(close.runAt.getTime()).toBe(dl.getTime());
    expect(await auditCount(r._id)).toBe(before + 1);
  });
  it("reminder already past runs on the next tick", async () => {
    const { r } = await open(10);
    await send(r._id);
    const [rem] = await jobs("reminder", r._id);
    expect(rem.runAt.getTime()).toBeLessThanOrEqual(now().getTime());
  });
});

describe("A6 failing job insert rolls everything back", () => {
  it("status, jobs and audit unchanged", async () => {
    const { r } = await open();
    const audits = await AuditLog.countDocuments();
    const spy = vi.spyOn(Job, "insertMany").mockRejectedValueOnce(new Error("jobs down"));
    expect((await send(r._id)).status).toBe(500);
    spy.mockRestore();
    expect((await Rfq.findById(r._id).lean())!.status).toBe("bid_approved");
    expect(await Job.countDocuments({ "payload.rfqId": String(r._id) })).toBe(0);
    expect(await AuditLog.countDocuments()).toBe(audits);
  });
});

describe("D7 deadline zone", () => {
  it("invalid IANA zone is rejected at send", async () => {
    const { r } = await open(48, { tz: "Mars/Olympus" });
    const res = await send(r._id);
    expect(res.status).toBe(422); expect(res.body.error).toBe("INVALID_TZ");
    expect((await Rfq.findById(r._id).lean())!.status).toBe("bid_approved");
  });
  it("scheduler closes at the stored UTC instant (deadline 2027-03-14 06:59Z, tz is display only)", async () => {
    await setNow(Date.parse("2027-03-01T00:00:00Z"));
    const dl = new Date("2027-03-14T06:59:00Z");
    const { r } = await open(1, { tz: "America/New_York", deadlineAt: dl });
    await send(r._id);
    await setNow(dl.getTime() - 1000); await tick();
    expect((await Rfq.findById(r._id).lean())!.status).toBe("open");
    await setNow(dl.getTime()); await tick();
    expect((await Rfq.findById(r._id).lean())!.status).toBe("closed");
  });
});

describe("email sink", () => {
  it("send_email writes only result {to,subject,body} and does no network I/O", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    const j = await Job.create({ type: "send_email", payload: { to: "x@y.test", subject: "S", body: "B" }, status: "queued", runAt: now() });
    await tick();
    const d = (await Job.findById(j._id).lean())!;
    expect(d.status).toBe("done"); expect(d.result).toEqual({ to: "x@y.test", subject: "S", body: "B" });
    expect(f).not.toHaveBeenCalled(); f.mockRestore();
  });
  it("send_email logs job id and supplierId only, no address or subject", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const sid = String(new Types.ObjectId());
    const j = await Job.create({ type: "send_email", payload: { supplierId: sid, to: "secret@y.test", subject: "TopSecretSubject", body: "B" }, status: "queued", runAt: now() });
    await tick();
    const out = log.mock.calls.flat().join("\n"); log.mockRestore();
    expect(out).not.toContain("secret@y.test"); expect(out).not.toContain("TopSecretSubject");
    expect(out).toContain(String(j._id)); expect(out).toContain(sid);
  });
});

describe("scheduler", () => {
  it("D4 two workers (tick calls) in one process, one database: every job runs exactly once", async () => {
    await Job.deleteMany({});
    await Job.insertMany(Array.from({ length: 20 }, (_, i) => ({ type: "send_email", payload: { to: `${i}@t`, subject: "s", body: "b" }, status: "queued", runAt: now() })));
    await Promise.all([tick("a"), tick("b")]);
    const all = await Job.find().lean();
    expect(all.every((j) => j.status === "done" && j.attempts === 1)).toBe(true);
    expect(new Set(all.map((j) => j.worker))).toEqual(new Set(["a", "b"]));
  });
  it("D5 a job whose lock expired is recovered", async () => {
    const j = await Job.create({ type: "send_email", payload: { to: "r@t", subject: "s", body: "b" }, status: "running", attempts: 1,
      lockedUntil: new Date(Date.now() - 1000), worker: "dead", runAt: now() });
    await tick();
    const d = (await Job.findById(j._id).lean())!;
    expect(d.status).toBe("done"); expect(d.attempts).toBe(2);
  });
  it("advancing the simulated clock does not expire a held lock", async () => {
    const j = await Job.create({ type: "send_email", payload: {}, status: "running", attempts: 1, lockedUntil: new Date(Date.now() + 60_000), worker: "busy", runAt: now() });
    await setNow(Date.now() + 1000 * HOUR); await tick();
    const d = (await Job.findById(j._id).lean())!;
    expect(d.status).toBe("running"); expect(d.worker).toBe("busy");
  });
  it("retries with backoff then fails keeping the error", async () => {
    const old = config.jobs.maxAttempts; config.jobs.maxAttempts = 2;
    try {
      const j = await Job.create({ type: "nope", payload: {}, status: "queued", runAt: now() });
      await tick();
      let d = (await Job.findById(j._id).lean())!;
      expect(d.status).toBe("queued"); expect(d.attempts).toBe(1); expect(d.error).toMatch(/nope/);
      expect(d.runAt.getTime() - now().getTime()).toBeGreaterThan(9000);
      await tick(); expect((await Job.findById(j._id).lean())!.attempts).toBe(1); // not due yet
      await setNow(Date.now() + 11_000); await tick();
      d = (await Job.findById(j._id).lean())!;
      expect(d.status).toBe("failed"); expect(d.attempts).toBe(2); expect(d.error).toMatch(/nope/);
    } finally { config.jobs.maxAttempts = old; }
  });
});

describe("D1/D2/D3 reminder and close", () => {
  it("reminds once, skips suppliers with a submitted quote, then closes and locks", async () => {
    const { A, B, r } = await open();
    await send(r._id);
    await Quote.create({ rfqId: r._id, supplierId: A._id, currentVersion: 1, status: "submitted" });
    const dl = (await Rfq.findById(r._id).lean())!.deadlineAt!;
    await setNow(dl.getTime() - 24 * HOUR + 60_000); await tick();

    const mine = await Rfq.findById(r._id).lean();
    expect(mine!.bidList.find((b) => String(b.supplierId) === String(A._id))!.reminderSentAt).toBeFalsy();
    expect(mine!.bidList.find((b) => String(b.supplierId) === String(B._id))!.reminderSentAt).toBeTruthy();
    const log = await AuditLog.find({ action: "rfq.reminder", "entity.id": String(r._id) }).lean();
    expect(log).toHaveLength(1); expect(log[0].after).toEqual({ supplierIds: [String(B._id)] });
    expect(log[0].actor).toEqual({ type: "system", id: "scheduler" }); expect(log[0].ip).toBeNull();
    const mails = (await jobs("send_email", r._id)).filter((j: any) => /reminder/i.test(j.payload.subject));
    expect(mails).toHaveLength(1);

    // D2: nothing more, and a re-run of the handler is idempotent
    const audits = await AuditLog.countDocuments();
    await setNow(dl.getTime() - 12 * HOUR); await tick();
    await Job.create({ type: "reminder", payload: { rfqId: String(r._id) }, status: "queued", runAt: now() }); await tick();
    expect(await AuditLog.countDocuments()).toBe(audits);
    expect((await jobs("send_email", r._id)).filter((j: any) => /reminder/i.test(j.payload.subject))).toHaveLength(1);

    // D3
    await setNow(dl.getTime() + 1000); await tick();
    expect((await Rfq.findById(r._id).lean())!.status).toBe("closed");
    expect((await Quote.findOne({ rfqId: r._id }).lean())!.status).toBe("locked");
    const closes = await AuditLog.find({ action: "rfq.close", "entity.id": String(r._id) }).lean();
    expect(closes).toHaveLength(1); expect(closes[0].actor).toEqual({ type: "system", id: "scheduler" });
    await Job.create({ type: "close_rfq", payload: { rfqId: String(r._id) }, status: "queued", runAt: now() }); await tick();
    expect(await AuditLog.countDocuments({ action: "rfq.close", "entity.id": String(r._id) })).toBe(1);
    expect((await Job.find({ type: "close_rfq", "payload.rfqId": String(r._id) }).lean()).every((j) => j.status === "done")).toBe(true);
  });
});
