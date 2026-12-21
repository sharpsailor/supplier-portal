import { Types } from "mongoose";
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "./auth.js";
import { AppError } from "./errors.js";
import { AuditLog, Part, Quote, QuoteVersion, RFQ_STATUSES, Rfq, STATES, Supplier, User } from "./models.js";
import { valid } from "./repo.js";
import { addSupplier, approveBidList, cancelApproval, createRfq, negotiate, requestApproval, sendRfq } from "./rfqs.js";
import { advanceClock } from "./clockAdmin.js";
import { now } from "./clock.js";
import { config } from "./config.js";
import { transition } from "./stateMachine.js";

export const staffRoutes = Router();
const wrap = (fn: any) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res)).catch(next);
const actor = (req: any) => ({ id: req.user.sub, role: req.user.role, supplierId: req.user.supplierId, ip: req.ip as string });
const buyer = [requireAuth, requireRole("buyer")], manager = [requireAuth, requireRole("manager")];
const bad = () => new AppError(400, "BAD_REQUEST", "Invalid request");

staffRoutes.post("/suppliers/:id/transition", ...manager, wrap(async (req: any, res: any) => {
  const b = z.object({ to: z.enum(STATES) }).safeParse(req.body);
  if (!b.success) throw bad();
  await transition(req.params.id, b.data.to, actor(req));
  res.json({ ok: true });
}));

// Generic update: whitelist only. state and previousState are never copied from the body.
staffRoutes.patch("/suppliers/:id", requireAuth, requireRole("buyer", "manager"), wrap(async (req: any, res: any) => {
  const patch = z.object({ name: z.string().min(1), commodities: z.array(z.string()) }).partial().parse(req.body);
  const r = await Supplier.updateOne({ _id: req.params.id }, { $set: patch });
  if (!r.matchedCount) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  res.json(await Supplier.findById(req.params.id).lean());
}));

staffRoutes.post("/rfqs", ...buyer, wrap(async (req: any, res: any) => {
  const b = z.object({ parts: z.array(z.object({ partId: z.string(), qty: z.number().int().positive() })).default([]),
    currency: z.string().optional(), deadlineAt: z.coerce.date().optional(), tz: z.string().optional() }).safeParse(req.body);
  if (!b.success) throw bad();
  res.status(201).json(await createRfq(actor(req), b.data));
}));
staffRoutes.post("/rfqs/:id/bidlist", ...buyer, wrap(async (req: any, res: any) => {
  const b = z.object({ supplierId: z.string() }).safeParse(req.body);
  if (!b.success) throw bad();
  const r = await addSupplier(req.params.id, b.data.supplierId, actor(req));
  res.status(r.added ? 201 : 200).json(r.entry);
}));
const step = (path: string, mw: any[], fn: typeof sendRfq) =>
  staffRoutes.post(`/rfqs/:id/${path}`, ...mw, wrap(async (req: any, res: any) => { await fn(req.params.id, actor(req)); res.json({ ok: true }); }));
step("request-approval", buyer, requestApproval);
step("approve-bidlist", manager, approveBidList);
step("send", buyer, sendRfq);
step("cancel-approval", [requireAuth, requireRole("buyer", "manager")], cancelApproval);

staffRoutes.post("/rfqs/:id/negotiate", ...buyer, wrap(async (req: any, res: any) => {
  const b = z.object({ supplierIds: z.array(z.string()).min(1), deadlineAt: z.coerce.date() }).strict().safeParse(req.body);
  if (!b.success || isNaN(b.data.deadlineAt.getTime())) throw bad();
  await negotiate(req.params.id, actor(req), b.data);
  res.json({ ok: true });
}));

// Server (simulated) time, so the UI picks deadlines against the clock the API judges them by.
staffRoutes.get("/time", requireAuth, requireRole("buyer", "manager"), (_req: any, res: any) => res.json({ now: now().toISOString() }));

// Simulated clock. Needs ENABLE_DEV_CLOCK=true and never in production.
staffRoutes.post("/dev/clock/advance", ...manager, wrap(async (req: any, res: any) => {
  if (!config.devClock) throw new AppError(403, "FORBIDDEN", "Clock advance is disabled");
  const b = z.object({ hours: z.number().positive() }).safeParse(req.body);
  if (!b.success) throw bad();
  res.json(await advanceClock(b.data.hours, actor(req)));
}));

// One batched lookup: user id -> name. Non-ObjectId ids (e.g. "scheduler") are skipped.
const userNames = async (ids: unknown[]) => new Map((await User.find({ _id: { $in: [...new Set(ids.filter((x): x is string => typeof x === "string" && Types.ObjectId.isValid(x)))] } }, { name: 1 }).lean()).map((u) => [String(u._id), u.name]));

staffRoutes.get("/audit", ...manager, wrap(async (_req: any, res: any) => {
  const es = await AuditLog.find().sort({ seq: -1 }).limit(100).lean(), names = await userNames(es.map((e: any) => e.actor?.id));
  // Labels are response-only. Batched: one query per entity type, plus suppliers for quotes.
  const ids = (t: string) => [...new Set(es.filter((e: any) => e.entity?.type === t && valid(e.entity.id)).map((e: any) => String(e.entity.id)))];
  const [rfqs, quotes] = await Promise.all([Rfq.find({ _id: { $in: ids("rfq") } }, { number: 1 }).lean(), Quote.find({ _id: { $in: ids("quote") } }, { supplierId: 1, currentVersion: 1 }).lean()]);
  const sups = new Map((await Supplier.find({ _id: { $in: [...ids("supplier"), ...quotes.map((q) => String(q.supplierId))] } }, { name: 1 }).lean()).map((x) => [String(x._id), x.name]));
  const label = new Map<string, string>([...rfqs.map((r) => [`rfq:${r._id}`, r.number] as [string, string]), ...[...sups].map(([k, v]) => [`supplier:${k}`, v] as [string, string]),
    ...quotes.map((q) => [`quote:${q._id}`, `${sups.get(String(q.supplierId)) ?? "Unknown supplier"}, v${q.currentVersion}`] as [string, string])]);
  res.json(es.map((e: any) => ({ ...e, actorName: e.actor?.id === "scheduler" && e.actor?.type === "system" ? "Scheduler" : names.get(String(e.actor?.id)) ?? null,
    entityLabel: e.entity?.type === "settings" && e.entity.id === "clock.offset" ? "Simulated clock" : label.get(`${e.entity?.type}:${e.entity?.id}`) ?? null })));
}));


// ---- Staff read views for the dashboard. Explicit DTO fields only; the POST routes stay the real enforcement. ----
const staff = [requireAuth, requireRole("buyer", "manager")];
const nf = () => new AppError(404, "NOT_FOUND", "RFQ not found");
const sid = (x: unknown) => String(x);

staffRoutes.get("/rfqs", ...staff, wrap(async (req: any, res: any) => {
  const q = z.object({ status: z.enum(RFQ_STATUSES).optional() }).safeParse(req.query);
  if (!q.success) throw bad();
  // Mongo sorts null first ascending, so a flag sorts the missing deadlines last.
  const rs = await Rfq.aggregate([{ $match: q.data.status ? { status: q.data.status } : {} },
    { $addFields: { _nul: { $cond: [{ $eq: [{ $type: "$deadlineAt" }, "date"] }, 0, 1] } } },
    { $sort: { _nul: 1, deadlineAt: 1, _id: 1 } }, { $limit: 200 }]);
  const counts = new Map((await Quote.aggregate([{ $match: { rfqId: { $in: rs.map((r) => r._id) }, currentVersion: { $gte: 1 } } },
    { $group: { _id: "$rfqId", n: { $sum: 1 } } }])).map((c) => [sid(c._id), c.n]));
  const names = await userNames(rs.map((r) => r.approvals?.bidList?.by));
  res.json(rs.map((r) => ({ id: sid(r._id), number: r.number, status: r.status, currency: r.currency, deadlineAt: r.deadlineAt ?? null, tz: r.tz ?? null,
    round: r.round ?? 1, bidListCount: (r.bidList ?? []).length, quotesReceived: counts.get(sid(r._id)) ?? 0, approvedBy: r.approvals?.bidList?.by ?? null, approvedByName: names.get(sid(r.approvals?.bidList?.by)) ?? null, createdAt: r.createdAt })));
}));

staffRoutes.get("/rfqs/:id", ...staff, wrap(async (req: any, res: any) => {
  const r = valid(req.params.id) ? await Rfq.findById(req.params.id).lean() : null;
  if (!r) throw nf();
  const [parts, sups] = await Promise.all([Part.find({ _id: { $in: r.parts.map((p: any) => p.partId) } }).lean(),
    Supplier.find({ _id: { $in: r.bidList.map((b: any) => b.supplierId) } }).lean()]);
  const part = new Map(parts.map((p) => [sid(p._id), p])), sup = new Map(sups.map((x) => [sid(x._id), x]));
  const by = r.approvals?.bidList, byName = (await userNames([by?.by])).get(sid(by?.by)) ?? null;
  res.json({ id: sid(r._id), number: r.number, status: r.status, currency: r.currency, deadlineAt: r.deadlineAt ?? null, tz: r.tz ?? null, round: r.round ?? 1,
    parts: r.parts.map((p: any) => ({ partId: sid(p.partId), number: part.get(sid(p.partId))?.number ?? null, name: part.get(sid(p.partId))?.name ?? null, qty: p.qty })),
    bidList: r.bidList.map((b: any) => ({ supplierId: sid(b.supplierId), name: sup.get(sid(b.supplierId))?.name ?? null, state: sup.get(sid(b.supplierId))?.state ?? null,
      invitedAt: b.invitedAt ?? null, reminderSentAt: b.reminderSentAt ?? null, closedAt: b.closedAt ?? null })),
    approvals: { bidList: by?.by ? { by: by.by, byName, at: by.at } : null }, approvedByName: byName,
    canSend: req.user.role === "buyer" && r.status === "bid_approved",
    canApprove: req.user.role === "manager" && r.status === "bid_pending" && sid(r.createdBy) !== req.user.sub });
}));

// Sealed bidding: the status is checked before any quote is read, so a 409 can never leak a bid.
const COMPARE_OK = ["closed", "awarding", "awarded"];
staffRoutes.get("/rfqs/:id/compare", ...staff, wrap(async (req: any, res: any) => {
  const r = valid(req.params.id) ? await Rfq.findById(req.params.id).lean() : null;
  if (!r) throw nf();
  if (!COMPARE_OK.includes(r.status)) throw new AppError(409, "RFQ_NOT_CLOSED", "Quotes are sealed until the RFQ is closed");
  const [parts, sups, quotes] = await Promise.all([Part.find({ _id: { $in: r.parts.map((p: any) => p.partId) } }).lean(),
    Supplier.find({ _id: { $in: r.bidList.map((b: any) => b.supplierId) } }).lean(), Quote.find({ rfqId: r._id, currentVersion: { $gte: 1 } }).lean()]);
  const vs = quotes.length ? await QuoteVersion.find({ $or: quotes.map((q) => ({ quoteId: q._id, version: q.currentVersion })) }).lean() : [];
  const num = new Map(parts.map((p) => [sid(p._id), p.number])), name = new Map(sups.map((s) => [sid(s._id), s.name]));
  const qty = new Map(r.parts.map((p: any) => [sid(p.partId), p.qty as number]));
  const quote = new Map(quotes.map((q) => [sid(q.supplierId), q])), ver = new Map(vs.map((v) => [sid(v.quoteId), v]));
  const suppliers = r.bidList.map((b: any) => {
    const q = quote.get(sid(b.supplierId)), v = q && ver.get(sid(q._id));
    if (!q || !v) return { supplierId: sid(b.supplierId), name: name.get(sid(b.supplierId)) ?? null, status: "none" as const, currentVersion: 0, lines: [], total: null }; // total null, not 0: nothing was quoted
    const lines = v.lines.map((l: any) => ({ lineId: l.lineId, unitPrice: l.unitPrice, leadTimeDays: l.leadTimeDays ?? null }));
    return { supplierId: sid(b.supplierId), name: name.get(sid(b.supplierId)) ?? null, status: q.status, currentVersion: q.currentVersion, lines,
      total: lines.reduce((t: number, l: any) => t + l.unitPrice * (qty.get(l.lineId) ?? 0), 0) };
  });
  const lowestPerLine: Record<string, string[]> = {};
  for (const p of r.parts) {
    const id = sid(p.partId), priced = suppliers.flatMap((s: any) => { const l = s.lines.find((x: any) => x.lineId === id); return l ? [{ id: s.supplierId, price: l.unitPrice }] : []; });
    const min = Math.min(...priced.map((x) => x.price));
    lowestPerLine[id] = priced.filter((x) => x.price === min).map((x) => x.id);
  }
  res.json({ rfqId: sid(r._id), currency: r.currency, round: r.round ?? 1,
    lines: r.parts.map((p: any) => ({ lineId: sid(p.partId), partNumber: num.get(sid(p.partId)) ?? null, qty: p.qty })), suppliers, lowestPerLine });
}));
