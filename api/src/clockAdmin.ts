import { append, type AuditActor } from "./audit.js";
import { now, setClockOffsetMs } from "./clock.js";
import { Setting } from "./models.js";
import { withTx } from "./tx.js";

const ID = "clock.offset";
const read = async () => ((await Setting.findById(ID).lean())?.value as number | undefined) ?? 0;

export const loadClockOffset = async () => setClockOffsetMs(await read());

export const advanceClock = (hours: number, actor: AuditActor) => withTx(async (s) => {
  const d = hours * 36e5;
  const ms = ((await Setting.findOneAndUpdate({ _id: ID }, { $inc: { value: d } }, { upsert: true, new: true, session: s }))!.value as number), before = ms - d;
  await append(s, { actor, action: "clock.advance", entity: { type: "settings", id: ID }, before: { offsetMs: before }, after: { offsetMs: ms } });
  return ms;
}).then((ms) => { setClockOffsetMs(ms); return { offsetMs: ms, now: now() }; });
