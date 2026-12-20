import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "./auth.js";
import { AppError } from "./errors.js";
import { AuditLog, STATES, Supplier } from "./models.js";
import { addSupplier, approveBidList, cancelApproval, createRfq, negotiate, requestApproval, sendRfq } from "./rfqs.js";
import { advanceClock } from "./clockAdmin.js";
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

// Simulated clock. Needs ENABLE_DEV_CLOCK=true and never in production.
staffRoutes.post("/dev/clock/advance", ...manager, wrap(async (req: any, res: any) => {
  if (!config.devClock) throw new AppError(403, "FORBIDDEN", "Clock advance is disabled");
  const b = z.object({ hours: z.number().positive() }).safeParse(req.body);
  if (!b.success) throw bad();
  res.json(await advanceClock(b.data.hours, actor(req)));
}));

staffRoutes.get("/audit", ...manager, wrap(async (_req: any, res: any) =>
  res.json(await AuditLog.find().sort({ seq: -1 }).limit(100).lean())));
