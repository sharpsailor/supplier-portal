import { ClientSession, Types } from "mongoose";
import { append, type AuditActor } from "./audit.js";
import { now } from "./clock.js";
import { AppError } from "./errors.js";
import { enqueue, emailJobs } from "./jobs.js";
import { Quote, Rfq, Supplier } from "./models.js";
import { withTx } from "./tx.js";

export const BID_LIST_CAP = 8;
const EDITABLE = ["draft", "bid_pending"];
const ELIGIBLE = ["approved", "active"];
const notFound = () => new AppError(404, "NOT_FOUND", "RFQ not found");
const oid = (id: string) => { if (!Types.ObjectId.isValid(id)) throw notFound(); return id; };

// Used when adding, approving and sending: every supplier must be Approved or Active right now.
async function checkEligible(ids: unknown[], s?: ClientSession) {
  const found = await Supplier.find({ _id: { $in: ids } }).session(s ?? null).lean();
  const bad = found.filter((x) => !ELIGIBLE.includes(x.state)).map((x) => `${x.name} (${x.state})`);
  if (found.length !== ids.length) bad.push("unknown supplier");
  if (bad.length) throw new AppError(422, "SUPPLIER_NOT_ELIGIBLE", `Not eligible for a bid list: ${bad.join(", ")}`);
}

export const createRfq = (actor: AuditActor, body: { parts: { partId: string; qty: number }[]; currency?: string; deadlineAt?: Date; tz?: string }) =>
  withTx(async (s) => {
    const _id = new Types.ObjectId();
    const [r] = await Rfq.create([{ ...body, _id, number: `RFQ-${String(_id).slice(-6).toUpperCase()}`, createdBy: actor.id }], { session: s });
    await append(s, { actor, action: "rfq.create", entity: { type: "rfq", id: String(_id) }, after: { status: "draft" } });
    return r.toObject();
  });

export async function addSupplier(rfqId: string, supplierId: string, actor: AuditActor) {
  oid(rfqId);
  const sup = Types.ObjectId.isValid(supplierId) ? await Supplier.findById(supplierId).lean() : null;
  if (!sup) throw new AppError(404, "SUPPLIER_NOT_FOUND", "Supplier not found");
  await checkEligible([sup._id]);
  return withTx(async (s) => {
    // Status, duplicate and cap are all conditions of this ONE update, so concurrent adds cannot overshoot.
    const r = await Rfq.updateOne({ _id: rfqId, status: { $in: EDITABLE }, "bidList.supplierId": { $ne: sup._id }, [`bidList.${BID_LIST_CAP - 1}`]: { $exists: false } },
      { $push: { bidList: { supplierId: sup._id, addedBy: actor.id, invitedAt: now() } }, $inc: { version: 1 } }, { session: s, strict: false });
    const cur = await Rfq.findById(rfqId).session(s).lean();
    if (!cur) throw notFound();
    const entry = cur.bidList.find((b) => String(b.supplierId) === String(sup._id))!;
    if (r.modifiedCount) {
      await append(s, { actor, action: "rfq.bidlist.add", entity: { type: "rfq", id: rfqId }, after: { supplierId: String(sup._id) } });
      return { added: true, entry };
    }
    if (entry) return { added: false, entry };
    if (!EDITABLE.includes(cur.status)) throw new AppError(409, "RFQ_NOT_EDITABLE", `Bid list cannot be changed in status ${cur.status}`);
    throw new AppError(422, "BID_LIST_FULL", `Bid list is full (max ${BID_LIST_CAP})`);
  });
}

interface Move { from: string[]; to: string; action: string; unset?: Record<string, 1>; set?: Record<string, unknown>;
  check?: (rfq: any, s: ClientSession) => Promise<void>; after?: (rfq: any, s: ClientSession) => Promise<void>; audit?: () => object }
// The only writer of rfqs.status. Pass `session` to join the caller's transaction (the scheduler does).
const move = (rfqId: string, actor: AuditActor, m: Move, session?: ClientSession) => (session ? (f: any) => f(session) : withTx)(async (s: ClientSession) => {
  oid(rfqId);
  const rfq = await Rfq.findById(rfqId).session(s).lean();
  if (!rfq) throw notFound();
  if (!m.from.includes(rfq.status)) throw new AppError(409, "ILLEGAL_TRANSITION", `${rfq.status} -> ${m.to} is not allowed`);
  await m.check?.(rfq, s);
  const r = await Rfq.updateOne({ _id: rfqId, status: rfq.status },
    { $set: { status: m.to, ...m.set }, ...(m.unset && { $unset: m.unset }), $inc: { version: 1 } }, { session: s });
  if (!r.matchedCount) throw new AppError(409, "ILLEGAL_TRANSITION", `${rfq.status} -> ${m.to}: RFQ changed concurrently`);
  await m.after?.(rfq, s);
  await append(s, { actor, action: m.action, entity: { type: "rfq", id: rfqId }, before: { status: rfq.status }, after: { status: m.to, ...m.audit?.() } });
});
const ids = (rfq: any) => rfq.bidList.map((b: any) => b.supplierId);

export const requestApproval = (id: string, actor: AuditActor) => move(id, actor, { from: ["draft"], to: "bid_pending", action: "rfq.bidlist.submit",
  check: async (r) => {
    if (!r.parts.length) throw new AppError(422, "NO_PARTS", "RFQ needs at least one part");
    if (!r.bidList.length) throw new AppError(422, "NO_SUPPLIERS", "RFQ needs at least one supplier");
  } });

export const approveBidList = (id: string, actor: AuditActor) => move(id, actor, { from: ["bid_pending"], to: "bid_approved", action: "rfq.bidlist.approve",
  set: { "approvals.bidList": { by: actor.id, at: now() } },
  check: async (r, s) => {
    if (String(r.createdBy) === actor.id) throw new AppError(403, "SELF_APPROVAL", "The builder of a bid list cannot approve it");
    await checkEligible(ids(r), s);
  } });

const DAY_MS = 864e5;
const validTz = (tz: string) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };

// Queues everything the RFQ needs in the same transaction as bid_approved -> open.
export const sendRfq = (id: string, actor: AuditActor, session?: ClientSession) => move(id, actor, { from: ["bid_approved"], to: "open", action: "rfq.send",
  check: async (r, s) => {
    await checkEligible(ids(r), s);
    if (!r.deadlineAt || r.deadlineAt <= now()) throw new AppError(422, "DEADLINE_NOT_FUTURE", "Deadline must be in the future");
    if (r.tz && !validTz(r.tz)) throw new AppError(422, "INVALID_TZ", `Unknown time zone ${r.tz}`);
  },
  after: async (r, s) => {
    const at = now(), remindAt = new Date(r.deadlineAt.getTime() - DAY_MS);
    await enqueue([
      ...(await emailJobs(r, ids(r), "invite", s)),
      { type: "reminder", payload: { rfqId: String(r._id) }, runAt: remindAt > at ? remindAt : at },
      { type: "close_rfq", payload: { rfqId: String(r._id) }, runAt: r.deadlineAt },
    ], s);
  } }, session);

export const closeRfq = (id: string, actor: AuditActor, session: ClientSession) => move(id, actor, { from: ["open"], to: "closed", action: "rfq.close",
  after: async (r, s) => { await Quote.updateMany({ rfqId: r._id, status: "submitted" }, { $set: { status: "locked" } }, { session: s }); } }, session);

// Q5: closed -> open again for chosen suppliers only, with a new deadline.
export const negotiate = (id: string, actor: AuditActor, b: { supplierIds: string[]; deadlineAt: Date }) => {
  const set: Record<string, unknown> = {};
  return move(id, actor, { from: ["closed"], to: "open", action: "rfq.negotiate", set, audit: () => ({ round: set.round, supplierIds: b.supplierIds }),
    check: async (r, s) => {
      const onList = new Set(ids(r).map(String));
      if (!b.supplierIds.length || !b.supplierIds.every((x) => onList.has(x))) throw new AppError(422, "NOT_ON_BID_LIST", "Suppliers must be a non-empty subset of the bid list");
      await checkEligible(b.supplierIds, s);
      if (b.deadlineAt <= now()) throw new AppError(422, "DEADLINE_NOT_FUTURE", "Deadline must be in the future");
      Object.assign(set, { round: (r.round ?? 1) + 1, roundSupplierIds: b.supplierIds, deadlineAt: b.deadlineAt });
    },
    after: async (r, s) => enqueue([...(await emailJobs(r, b.supplierIds, "negotiate", s, b.deadlineAt)),
      { type: "close_rfq", payload: { rfqId: String(r._id) }, runAt: b.deadlineAt }], s) });
};

export const cancelApproval = (id: string, actor: AuditActor) => move(id, actor, { from: ["bid_pending", "bid_approved"], to: "draft",
  action: "rfq.bidlist.cancel", unset: { "approvals.bidList": 1 } });
