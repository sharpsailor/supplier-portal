import mongoose, { ClientSession } from "mongoose";
// Retries transient conflicts; any throw aborts the whole transaction.
export const withTx = <T>(fn: (s: ClientSession) => Promise<T>): Promise<T> => mongoose.connection.transaction(fn);
