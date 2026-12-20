import type { ClientSession } from "mongoose";
import { append } from "./audit.js";
import { now } from "./clock.js";
import { emailJobs, enqueue } from "./jobs.js";
import { Quote, Rfq } from "./models.js";
import { closeRfq } from "./rfqs.js";

export const schedulerActor = { type: "system", id: "scheduler" };
type Handler = (job: any, s: ClientSession) => Promise<unknown>;

export const handlers: Record<string, Handler> = {
  // Email sink: no SMTP, no network. The "sent" message is the job result.
  async send_email(job) {
    const { to, subject, body, supplierId } = job.payload;
    console.log(JSON.stringify({ email: { job: String(job._id), supplierId } }));
    return { to, subject, body };
  },

  // One job per RFQ. reminderSentAt null in the filter makes each supplier's reminder happen once.
  async reminder(job, s) {
    const rfq = await Rfq.findById(job.payload.rfqId).session(s).lean();
    if (!rfq || rfq.status !== "open") return;
    const eligible = rfq.bidList.filter((b) => (rfq.round ?? 1) === 1 || rfq.roundSupplierIds.some((x) => String(x) === String(b.supplierId)));
    const reminded: unknown[] = [];
    for (const b of eligible) {
      if (await Quote.exists({ rfqId: rfq._id, supplierId: b.supplierId, status: "submitted" }).session(s)) continue;
      const r = await Rfq.updateOne({ _id: rfq._id, bidList: { $elemMatch: { supplierId: b.supplierId, reminderSentAt: null } } },
        { $set: { "bidList.$.reminderSentAt": now() } }, { session: s });
      if (r.modifiedCount) reminded.push(b.supplierId);
    }
    if (!reminded.length) return;
    await enqueue(await emailJobs(rfq, reminded, "reminder", s), s);
    await append(s, { actor: schedulerActor, action: "rfq.reminder", entity: { type: "rfq", id: String(rfq._id) }, after: { supplierIds: reminded.map(String) } });
  },

  // Idempotent: a second run on a closed RFQ does nothing.
  async close_rfq(job, s) {
    const rfq = await Rfq.findById(job.payload.rfqId).session(s).lean();
    if (rfq?.status === "open") await closeRfq(job.payload.rfqId, schedulerActor, s);
  },
};
