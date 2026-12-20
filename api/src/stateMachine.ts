import type { ClientSession } from "mongoose";
import { append } from "./audit.js";
import { AppError } from "./errors.js";
import { Supplier } from "./models.js";
import { withTx } from "./tx.js";

export type SupplierState = "candidate" | "approved" | "active" | "blocked";
export interface Actor { id: string; role: string; supplierId?: string }
export const systemActor: Actor = { id: "system", role: "system" };

const allowed: Record<SupplierState, SupplierState[]> = {
  candidate: ["approved", "blocked"], approved: ["active", "blocked"], active: ["blocked"], blocked: [/* previousState only */],
};
const forbidden = (m: string) => new AppError(403, "FORBIDDEN", m);

// The only writer of suppliers.state / previousState.
export async function transition(supplierId: string, to: SupplierState, actor: Actor, session?: ClientSession): Promise<void> {
  if (!["manager", "system"].includes(actor.role)) throw forbidden("Only a manager can change supplier state");
  if (!session) return withTx((s) => transition(supplierId, to, actor, s));

  const sup = await Supplier.findById(supplierId).session(session).lean();
  if (!sup) throw new AppError(404, "NOT_FOUND", "Supplier not found");
  const from = sup.state as SupplierState;
  // approved>active belongs to the award approval (system). Unblocking is a manager move, whatever the target.
  const need = to === "active" && from !== "blocked" ? "system" : "manager";
  if (actor.role !== need) throw forbidden(`${from} -> ${to} requires role ${need}`);

  if (!allowed[from].includes(to) && !(from === "blocked" && to === sup.previousState))
    throw new AppError(409, "ILLEGAL_TRANSITION", `${from} -> ${to} is not allowed`);

  const r = await Supplier.updateOne({ _id: supplierId, state: from },
    { $set: { state: to, previousState: to === "blocked" ? from : null }, $inc: { version: 1 } }, { session });
  if (r.matchedCount === 0) throw new AppError(409, "ILLEGAL_TRANSITION", `${from} -> ${to}: supplier changed concurrently`);
  await append(session, { actor, action: "supplier.state.change", entity: { type: "supplier", id: supplierId },
    before: { state: from }, after: { state: to } });
}
