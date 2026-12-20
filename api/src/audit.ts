import { createHash } from "node:crypto";
import type { ClientSession } from "mongoose";
import { now } from "./clock.js";
import { AuditHead, AuditLog } from "./models.js";

export interface AuditActor { id: string; role?: string; type?: string; supplierId?: string; ip?: string | null }

export const initAudit = () =>
  AuditHead.updateOne({ _id: "head" }, { $setOnInsert: { seq: 0, hash: "GENESIS" } }, { upsert: true });

// Always called inside the caller's transaction. The head bump serialises concurrent appenders.
export async function append(session: ClientSession, e: { actor: AuditActor; action: string; entity: { type: string; id: string }; before?: unknown; after?: unknown }) {
  const head = await AuditHead.findOneAndUpdate({ _id: "head" }, { $inc: { seq: 1 } }, { new: true, session });
  if (!head) throw new Error("audit head missing");
  const { ip, ...actor } = e.actor;
  const entry = { seq: head.seq, at: now(), actor, action: e.action, entity: e.entity, ip: ip ?? null, before: e.before ?? null, after: e.after ?? null };
  const prevHash = head.hash;
  const hash = createHash("sha256").update(prevHash + JSON.stringify(entry)).digest("hex");
  await AuditLog.create([{ ...entry, prevHash, hash }], { session });
  await AuditHead.updateOne({ _id: "head" }, { $set: { hash } }, { session });
}
