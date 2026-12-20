import { Supplier } from "./models.js";
import { systemActor, transition } from "./stateMachine.js";
import { withTx } from "./tx.js";

// Award approval: winners become Active, in this transaction. (Award record and RFQ>awarded join here later.)
export const approveAward = (winnerIds: string[]) => withTx(async (s) => {
  const todo = await Supplier.find({ _id: { $in: winnerIds }, state: { $ne: "active" } }).session(s).distinct("_id");
  for (const id of todo) await transition(String(id), "active", systemActor, s);
});
