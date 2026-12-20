import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { config } from "./config.js";

export type Role = "buyer" | "manager" | "supplier";
export interface Principal { sub: string; role: Role; supplierId?: string }

export const hash = (pw: string) => bcrypt.hashSync(pw, 10);
export const verify = (pw: string, h: string) => bcrypt.compareSync(pw, h);
export const sign = (p: Principal) => jwt.sign(p, config.jwtSecret, { expiresIn: "1h" });

declare module "express-serve-static-core" { interface Request { user?: Principal } }

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  if (!m) return res.status(401).json({ error: "UNAUTHENTICATED" });
  try {
    req.user = jwt.verify(m[1], config.jwtSecret) as Principal;
    // A supplier never chooses which supplier it is: drop any supplierId the client sends.
    if (req.user.role === "supplier") { delete req.body?.supplierId; delete req.query.supplierId; }
    next();
  }
  catch { res.status(401).json({ error: "UNAUTHENTICATED" }); }
}

export const requireRole = (...roles: Role[]) => Object.assign(
  (req: Request, res: Response, next: NextFunction) =>
    roles.includes(req.user!.role) ? next() : res.status(403).json({ error: "FORBIDDEN" }),
  { roles }); // roles is read by the isolation route sweep
