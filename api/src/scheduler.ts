import { randomUUID } from "node:crypto";
import { now, realNow } from "./clock.js";
import { loadClockOffset } from "./clockAdmin.js";
import { config } from "./config.js";
import { handlers } from "./handlers.js";
import { Job } from "./models.js";
import { withTx } from "./tx.js";

const instanceId = randomUUID();

// Locks use real time; runAt uses the simulated clock.
export async function tick(worker = instanceId) {
  await loadClockOffset();
  await Job.updateMany({ status: "running", lockedUntil: { $lt: new Date(realNow()) } }, { $set: { status: "queued" } });
  for (;;) {
    const job = await Job.findOneAndUpdate({ status: "queued", runAt: { $lte: now() } },
      { $set: { status: "running", lockedUntil: new Date(realNow() + config.jobs.lockMs), worker }, $inc: { attempts: 1 } },
      { sort: { runAt: 1 }, returnDocument: "after" });
    if (!job) return;
    try {
      await withTx(async (s) => {
        const handler = handlers[job.type];
        if (!handler) throw new Error(`no handler for job type ${job.type}`);
        const result = await handler(job, s);
        // Same transaction as the handler's writes. No match means we lost the lock: abort.
        const r = await Job.updateOne({ _id: job._id, status: "running", worker }, { $set: { status: "done", ...(result !== undefined && { result }) } }, { session: s });
        if (!r.matchedCount) throw new Error("lock lost");
      });
    } catch (e: any) {
      const failed = job.attempts >= config.jobs.maxAttempts;
      await Job.updateOne({ _id: job._id, status: "running", worker }, { $set: { error: String(e?.message ?? e),
        ...(failed ? { status: "failed" } : { status: "queued", runAt: new Date(now().getTime() + config.jobs.backoffBaseMs * 2 ** (job.attempts - 1)) }) } });
    }
  }
}

let busy = false;
export const startScheduler = () => setInterval(async () => {
  if (busy) return;
  busy = true;
  try { await tick(); } catch (e) { console.error("scheduler tick failed", e); } finally { busy = false; }
}, config.jobs.tickMs);
