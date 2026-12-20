import { randomUUID } from "node:crypto";
import mongoose, { Types } from "mongoose";
import { sign, type Role } from "../src/auth.js";
import { initAudit } from "../src/audit.js";
import { setClockOffsetMs } from "../src/clock.js";
import { AuditLog, Part, Rfq, Setting, Supplier } from "../src/models.js";

// Needs a MongoDB replica set (transactions). Each test file gets its own throwaway database.
const URL = process.env.TEST_MONGO_URL ?? "mongodb://localhost:27099/?directConnection=true";

export async function setup() {
  await mongoose.connect(URL, { dbName: `t_${randomUUID().slice(0, 8)}` });
  await Promise.all(Object.values(mongoose.models).map((m) => m.createCollection()));
  await initAudit();
}
export async function teardown() {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

export const auth = (role: Role, supplierId?: string, sub = String(new Types.ObjectId())) =>
  ({ Authorization: `Bearer ${sign({ sub, role, supplierId })}` });

let n = 0;
export const mkSupplier = async (state: string, previousState?: string) =>
  Supplier.create({ name: `Supplier ${++n} ${state}`, state, previousState });
export const mkPart = () => Part.create({ number: `P-${++n}`, name: "part" });
export const mkRfq = async (over: Record<string, unknown> = {}) =>
  Rfq.create({ number: `R-${++n}`, status: "draft", createdBy: new Types.ObjectId(), parts: [{ partId: (await mkPart())._id, qty: 1 }],
    deadlineAt: new Date(Date.now() + 7 * 864e5), ...over });
export const invite = (...s: { _id: Types.ObjectId }[]) => s.map((x) => ({ supplierId: x._id, addedBy: "t", invitedAt: new Date() }));
export const auditCount = (id: unknown) => AuditLog.countDocuments({ "entity.id": String(id) });

// Simulated clock: write the DB (the scheduler re-reads it each tick) and memory.
export const setNow = async (at: Date | number) => {
  const ms = new Date(at).getTime() - Date.now();
  await Setting.updateOne({ _id: "clock.offset" }, { $set: { value: ms } }, { upsert: true });
  setClockOffsetMs(ms);
};
export const resetClock = async () => { await Setting.deleteOne({ _id: "clock.offset" }); setClockOffsetMs(0); };
