import { Types } from "mongoose";
import { AppError } from "./errors.js";
import { append, type AuditActor } from "./audit.js";
import { now } from "./clock.js";
import { Part, Quote, QuoteVersion, Rfq, Supplier } from "./models.js";
import { withTx } from "./tx.js";

// Statuses in which an invited supplier may see an RFQ (it has been sent).
export const INVITE_VISIBLE = ["open", "closed", "awarding", "awarded"];
export const valid = (id: unknown): id is string => typeof id === "string" && Types.ObjectId.isValid(id) && String(new Types.ObjectId(id)) === id;

// Supplier DTO: explicit fields only, never the whole bid list.
const dto = (r: any, q: any, pm: Map<string, any>) => ({ id: String(r._id), number: r.number, status: r.status, currency: r.currency, deadlineAt: r.deadlineAt, tz: r.tz,
  parts: (r.parts ?? []).map((p: any) => ({ partId: String(p.partId), number: pm.get(String(p.partId))?.number ?? null, name: pm.get(String(p.partId))?.name ?? null, qty: p.qty })), invitedAt: r.bidList?.[0]?.invitedAt,
  round: r.round ?? 1, quote: { status: q?.status ?? "none", currentVersion: q?.currentVersion ?? 0 } }); // "none" is read-time only

export interface QuoteBody { currency: string; note?: string; lines: { lineId: string; unitPrice: number; leadTimeDays?: number; note?: string }[] }
const NOT_OPEN = ["draft", "bid_pending", "bid_approved", "cancelled"];

const partMap = async (rs: any[]) => new Map((await Part.find({ _id: { $in: rs.flatMap((r) => (r.parts ?? []).map((p: any) => p.partId)) } }).lean()).map((p) => [String(p._id), p]));

// Every supplier-facing read goes through here. supplierId comes only from the verified token.
export const repo = {
  forSupplier(supplierId?: string) {
    if (!valid(supplierId)) throw new AppError(403, "FORBIDDEN", "No supplier on token");
    const sid = new Types.ObjectId(supplierId);
    const mine = { bidList: { $elemMatch: { supplierId: sid } }, status: { $in: INVITE_VISIBLE } };
    const member = { bidList: { $elemMatch: { supplierId: sid } } };
    const proj = { number: 1, status: 1, currency: 1, deadlineAt: 1, tz: 1, parts: 1, round: 1, bidList: { $elemMatch: { supplierId: sid } } };
    return {
      invitations: async () => {
        const rs = await Rfq.find(mine, proj).sort({ deadlineAt: 1 }).lean();
        const qs = new Map((await Quote.find({ supplierId: sid, rfqId: { $in: rs.map((r) => r._id) } }).lean()).map((q) => [String(q.rfqId), q]));
        const pm = await partMap(rs);
        return rs.map((r) => dto(r, qs.get(String(r._id)), pm));
      },
      invitation: async (rfqId: string) => {
        const r = valid(rfqId) ? await Rfq.findOne({ _id: rfqId, ...mine }, proj).lean() : null;
        return r ? dto(r, await Quote.findOne({ rfqId, supplierId: sid }).lean(), await partMap([r])) : null;
      },
      // null (404) unless this supplier is on the RFQ's bid list.
      quote: async (rfqId: string) => {
        if (!valid(rfqId) || !(await Rfq.exists({ _id: rfqId, ...member }))) return null;
        const q = await Quote.findOne({ rfqId, supplierId: sid }).lean();
        return { rfqId, status: q?.status ?? "none", currentVersion: q?.currentVersion ?? 0 };
      },
      versions: async (rfqId: string) => {
        if (!valid(rfqId) || !(await Rfq.exists({ _id: rfqId, ...member }))) return null;
        const q = await Quote.findOne({ rfqId, supplierId: sid }).lean();
        const vs = q ? await QuoteVersion.find({ quoteId: q._id, supplierId: sid }).sort({ version: 1 }).lean() : [];
        return vs.map((v) => ({ version: v.version, round: v.round, currency: v.currency, note: v.note, lines: v.lines, submittedAt: v.submittedAt }));
      },
      submitQuote: (rfqId: string, b: QuoteBody, actor: AuditActor) => withTx(async (s) => {
        const rfq = valid(rfqId) ? await Rfq.findOne({ _id: rfqId, ...member }).session(s).lean() : null;
        if (!rfq) throw new AppError(404, "NOT_FOUND", "Not found");
        if (NOT_OPEN.includes(rfq.status)) throw new AppError(409, "RFQ_NOT_OPEN", "RFQ is not open yet");
        if (rfq.status !== "open" || !rfq.deadlineAt || now() >= rfq.deadlineAt) throw new AppError(409, "RFQ_CLOSED", "RFQ is closed for quotes");
        const round = rfq.round ?? 1;
        if (round > 1 && !rfq.roundSupplierIds.some((x) => String(x) === String(sid))) throw new AppError(403, "FORBIDDEN", "Not invited to this round");
        const sup = await Supplier.findById(sid).session(s).lean();
        if (!sup || !["approved", "active"].includes(sup.state)) throw new AppError(403, "FORBIDDEN", "Supplier not eligible");
        const ids = rfq.parts.map((p: any) => String(p.partId)), seen = new Set<string>();
        for (const l of b.lines) {
          if (!ids.includes(l.lineId) || seen.has(l.lineId)) throw new AppError(422, "INVALID_LINE", `Line ${l.lineId} is unknown or duplicated`);
          seen.add(l.lineId);
        }
        if (b.currency !== rfq.currency) throw new AppError(422, "CURRENCY_MISMATCH", `Currency must be ${rfq.currency}`);
        const q = (await Quote.findOneAndUpdate({ rfqId, supplierId: sid }, { $setOnInsert: { currentVersion: 0 } }, { upsert: true, new: true, session: s }))!;
        const version = q.currentVersion + 1;
        await QuoteVersion.create([{ ...b, quoteId: q._id, rfqId, supplierId: sid, version, round, submittedAt: now(), submittedBy: actor.id }], { session: s });
        const r = await Quote.updateOne({ _id: q._id, currentVersion: q.currentVersion }, { $set: { currentVersion: version, status: "submitted" } }, { session: s });
        if (!r.matchedCount) throw new AppError(409, "CONFLICT", "Quote changed concurrently");
        await append(s, { actor, action: "quote.submit", entity: { type: "quote", id: String(q._id) }, after: { rfqId, version, round } });
        return { version, status: "submitted" as const };
      }),
    };
  },
};
