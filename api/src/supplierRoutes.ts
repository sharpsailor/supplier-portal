import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "./auth.js";
import { AppError } from "./errors.js";
import { repo } from "./repo.js";

export const supplierRoutes = Router();
const wrap = (fn: any) => (req: any, res: any, next: any) => Promise.resolve(fn(req, res)).catch(next);

supplierRoutes.get("/me/invitations", requireAuth, requireRole("supplier"), wrap(async (req: any, res: any) =>
  res.json(await repo.forSupplier(req.user.supplierId).invitations())));

supplierRoutes.get("/me/invitations/:rfqId", requireAuth, requireRole("supplier"), wrap(async (req: any, res: any) => {
  const r = await repo.forSupplier(req.user.supplierId).invitation(req.params.rfqId);
  if (!r) throw new AppError(404, "NOT_FOUND", "Not found");
  res.json(r);
}));

const quoteBody = z.object({
  currency: z.string().min(1),
  lines: z.array(z.object({ lineId: z.string().min(1), unitPrice: z.number().min(0), leadTimeDays: z.number().int().min(0).optional(), note: z.string().optional() }).strict()).min(1),
  note: z.string().optional(),
}).strict();
const sup = [requireAuth, requireRole("supplier")];
const found = (r: unknown) => { if (!r) throw new AppError(404, "NOT_FOUND", "Not found"); return r; };

supplierRoutes.post("/me/rfqs/:rfqId/quote", ...sup, wrap(async (req: any, res: any) => {
  const b = quoteBody.parse(req.body);
  const u = req.user;
  res.status(201).json(await repo.forSupplier(u.supplierId).submitQuote(req.params.rfqId, b,
    { id: u.sub, role: "supplier", supplierId: u.supplierId, ip: req.ip }));
}));
supplierRoutes.get("/me/quotes/:rfqId", ...sup, wrap(async (req: any, res: any) =>
  res.json(found(await repo.forSupplier(req.user.supplierId).quote(req.params.rfqId)))));
supplierRoutes.get("/me/quotes/:rfqId/versions", ...sup, wrap(async (req: any, res: any) =>
  res.json(found(await repo.forSupplier(req.user.supplierId).versions(req.params.rfqId)))));
