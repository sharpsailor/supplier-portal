import type { ClientSession } from "mongoose";
import { now } from "./clock.js";
import { Job, Supplier } from "./models.js";

export interface NewJob { type: string; payload: unknown; runAt: Date }

// Always inside the caller's transaction, so jobs exist if and only if the state change committed.
export const enqueue = async (jobs: NewJob[], session: ClientSession) => {
  if (jobs.length) await Job.insertMany(jobs.map((j) => ({ ...j, status: "queued" })), { session });
};

// One send_email job per supplier. Email is a sink: the job's result is the only place it goes.
export async function emailJobs(rfq: any, supplierIds: unknown[], kind: "invite" | "reminder" | "negotiate", s: ClientSession, deadline = rfq.deadlineAt): Promise<NewJob[]> {
  const sups = await Supplier.find({ _id: { $in: supplierIds } }).session(s).lean();
  const subject = { invite: `Invitation to quote: ${rfq.number}`, reminder: `Reminder: ${rfq.number} closes soon`, negotiate: `New negotiation round: ${rfq.number}` }[kind];
  return sups.map((x) => ({ type: "send_email", runAt: now(), payload: { rfqId: String(rfq._id), supplierId: String(x._id), subject,
    to: x.contacts.map((c) => c.email).filter(Boolean).join(",") || `supplier:${x._id}`,
    body: `${subject}. Deadline: ${deadline.toISOString()} (${rfq.tz ?? "UTC"}).` } }));
}
