import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { requireAuth, requireRole, sign, verify } from "./auth.js";
import { AppError } from "./errors.js";
import { Part, Supplier, User } from "./models.js";
import { movesFor, type SupplierState } from "./stateMachine.js";
import { staffRoutes } from "./routes.js";
import { supplierRoutes } from "./supplierRoutes.js";

export const app = express();
app.use(express.json());
const api = express.Router();

api.get("/health", (_req, res) =>
  mongoose.connection.readyState === 1 ? res.json({ ok: true }) : res.status(503).json({ ok: false }));

api.post("/auth/login", async (req, res) => {
  const body = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "BAD_REQUEST" });
  const user = await User.findOne({ email: body.data.email.toLowerCase() });
  if (!user || !verify(body.data.password, user.passwordHash))
    return res.status(401).json({ error: "INVALID_CREDENTIALS" });
  const token = sign({ sub: String(user._id), role: user.role, supplierId: user.supplierId?.toString() });
  res.json({ token, user: { name: user.name, email: user.email, role: user.role } });
});

api.get("/me", requireAuth, (req, res) => res.json(req.user));

// Staff only. Suppliers never list suppliers.
api.get("/suppliers", requireAuth, requireRole("buyer", "manager"), async (_req, res) =>
  res.json((await Supplier.find().sort({ name: 1 }).lean()).map((s) =>
    ({ ...s, previousState: s.previousState ?? null, moves: movesFor(s.state as SupplierState, s.previousState) }))));

api.get("/parts", requireAuth, requireRole("buyer", "manager"), async (_req, res) =>
  res.json(await Part.find().lean()));

api.use(staffRoutes, supplierRoutes);
app.use("/api", api);
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof AppError) return res.status(err.status).json({ error: err.code, message: err.message });
  if (err instanceof z.ZodError) return res.status(400).json({ error: "BAD_REQUEST" });
  if (err?.name === "CastError") return res.status(404).json({ error: "NOT_FOUND" });
  console.error(err);
  res.status(500).json({ error: "INTERNAL" });
});
