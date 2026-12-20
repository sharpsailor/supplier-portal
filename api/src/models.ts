import mongoose, { Schema, InferSchemaType } from "mongoose";

export const ROLES = ["buyer", "manager", "supplier"] as const;
export const RFQ_STATUSES = ["draft", "bid_pending", "bid_approved", "open", "closed", "awarding", "awarded", "cancelled"] as const;
export const STATES = ["candidate", "approved", "active", "blocked"] as const;

const userSchema = new Schema({
  email: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ROLES, required: true },
  supplierId: { type: Schema.Types.ObjectId, ref: "Supplier" }, // set only for supplier users
});

const supplierSchema = new Schema({
  name: { type: String, required: true, unique: true },
  state: { type: String, enum: STATES, required: true, default: "candidate" },
  previousState: { type: String, enum: STATES },
  sites: [{ name: String, country: String, supplierCode: String }],
  contacts: [{ name: String, email: String, role: String }],
  commodities: [String],
  version: { type: Number, default: 0 },
}, { timestamps: true });
supplierSchema.index({ state: 1, name: 1 });

const partSchema = new Schema({
  number: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  commodity: String,
  modelFile: String,   // path under FILES_DIR
  modelSource: String, // where the model came from (licence and credit)
});

const rfqSchema = new Schema({
  number: { type: String, required: true, unique: true },
  status: { type: String, enum: RFQ_STATUSES, required: true, default: "draft" },
  parts: [{ _id: false, partId: { type: Schema.Types.ObjectId, ref: "Part" }, qty: Number }],
  currency: { type: String, default: "EUR" },
  deadlineAt: Date, // UTC instant
  tz: String,       // IANA name of the deadline's zone, validated at send
  round: { type: Number, default: 1 },
  roundSupplierIds: [Schema.Types.ObjectId], // who may submit when round > 1
  bidList: [{ _id: false, supplierId: { type: Schema.Types.ObjectId, ref: "Supplier" }, addedBy: String, invitedAt: Date, reminderSentAt: Date, closedAt: Date }],
  approvals: { bidList: { by: String, at: Date } },
  createdBy: { type: Schema.Types.ObjectId, required: true },
  version: { type: Number, default: 0 },
}, { timestamps: true });
rfqSchema.index({ "bidList.supplierId": 1, status: 1, deadlineAt: 1 });

const auditLogSchema = new Schema({
  seq: { type: Number, required: true, unique: true }, at: Date, actor: Schema.Types.Mixed, action: String, ip: String,
  entity: Schema.Types.Mixed, before: Schema.Types.Mixed, after: Schema.Types.Mixed, prevHash: String, hash: String,
}, { versionKey: false });
auditLogSchema.index({ "entity.type": 1, "entity.id": 1, seq: 1 });
const auditHeadSchema = new Schema({ _id: String, seq: Number, hash: String }, { versionKey: false });

const jobSchema = new Schema({
  type: { type: String, required: true }, payload: Schema.Types.Mixed,
  status: { type: String, enum: ["queued", "running", "done", "failed"], default: "queued" },
  runAt: { type: Date, required: true }, lockedUntil: Date, worker: String, attempts: { type: Number, default: 0 },
  error: String, result: Schema.Types.Mixed,
}, { timestamps: true });
jobSchema.index({ status: 1, runAt: 1 });

// "none" is never stored: it is what a bid-list supplier with no row reads as.
const quoteSchema = new Schema({
  rfqId: { type: Schema.Types.ObjectId, required: true }, supplierId: { type: Schema.Types.ObjectId, required: true },
  currentVersion: { type: Number, default: 0 }, status: { type: String, enum: ["submitted", "locked"], default: "submitted" },
}, { timestamps: true });
quoteSchema.index({ rfqId: 1, supplierId: 1 }, { unique: true });
quoteSchema.index({ supplierId: 1, rfqId: 1 });

const quoteVersionSchema = new Schema({
  quoteId: { type: Schema.Types.ObjectId, required: true }, rfqId: { type: Schema.Types.ObjectId, required: true },
  supplierId: { type: Schema.Types.ObjectId, required: true }, version: { type: Number, required: true }, round: { type: Number, default: 1 },
  currency: String, note: String,
  lines: [{ _id: false, lineId: String, unitPrice: Number, leadTimeDays: Number, note: String }],
  submittedAt: Date, submittedBy: String,
}, { versionKey: false });
quoteVersionSchema.index({ quoteId: 1, version: -1 }, { unique: true });
// Immutable: inserts only. (Raw driver access bypasses model hooks; the DB user should lack update/remove on this collection.)
const immutable = () => { throw new Error("quote_versions are immutable"); };
quoteVersionSchema.pre(["updateOne", "updateMany", "replaceOne", "findOneAndUpdate", "findOneAndReplace", "findOneAndDelete", "deleteMany", "bulkWrite"] as any, immutable);
quoteVersionSchema.pre("deleteOne", { document: true, query: true }, immutable);
quoteVersionSchema.pre("save", function () { if (!this.isNew) immutable(); });

const settingSchema = new Schema({ _id: String, value: Schema.Types.Mixed }, { versionKey: false });

export const Rfq = mongoose.model("Rfq", rfqSchema);
export const AuditLog = mongoose.model("AuditLog", auditLogSchema, "audit_log");
export const AuditHead = mongoose.model("AuditHead", auditHeadSchema, "audit_head");
export const Job = mongoose.model("Job", jobSchema);
export const Quote = mongoose.model("Quote", quoteSchema);
export const QuoteVersion = mongoose.model("QuoteVersion", quoteVersionSchema, "quote_versions");
export const Setting = mongoose.model("Setting", settingSchema);
export const User = mongoose.model("User", userSchema);
export const Supplier = mongoose.model("Supplier", supplierSchema);
export const Part = mongoose.model("Part", partSchema);
export type UserDoc = InferSchemaType<typeof userSchema>;
