# Database Design and Data Flows (MongoDB)

Only the API reads or writes MongoDB. Every money, state or approval change writes an audit entry in the same transaction. MongoDB runs as a replica set (one node in Part C) so transactions work.

## 1. Collections

| Collection | Holds | Embedded or referenced |
|---|---|---|
| `users` | login, role, `supplierId` for supplier users | references supplier |
| `suppliers` | company, state, sites, contacts, commodities, bank (encrypted) | sites, contacts, commodities, bank embedded (always read with the supplier, small) |
| `registrations` | the 7 steps, per-item OK / Not OK, due dates | references supplier |
| `documents` | file metadata, hash, scan status, owner | references supplier, rfq |
| `parts` | part number, PLM data, model file | referenced by RFQs |
| `rfqs` | status, deadline, parts, bid list, approvals | parts and bid list embedded (max 40 and 8, bounded) |
| `quotes` | one per RFQ and supplier, pointer to current version | references rfq, supplier |
| `quote_versions` | every version, never updated | references quote (unbounded growth, so separate) |
| `extractions` | AI fields per upload, flags, buyer corrections | references document, quote version |
| `awards` | recommendation, shares, approval, result | references rfq, suppliers |
| `comments` | 3D pins and replies | references rfq, part, supplier |
| `allocations` | buyer / manager / quality per commodity and plant | |
| `approvals` | generic approval requests with limits and escalation | |
| `jobs` | emails, extraction dispatch, reminders, closes | |
| `audit_log` | append-only, hash-chained | |
| `audit_head` | one document holding last sequence and hash | |
| `settings` | simulated clock, holiday calendar | |

Rule of thumb used: embed what is small, bounded and always read together. Reference what grows or is read on its own.

## 2. Document shapes (main ones)

```js
// suppliers
{ _id, name, state: "candidate|approved|active|blocked", previousState,
  sites: [{ siteId, name, address, country, supplierCode }],   // code issued on approval
  contacts: [{ name, email, role }],
  commodities: ["castings"],
  bank: { ciphertext, keyId },                                  // field-level encryption
  version, createdAt }

// rfqs
{ _id, number, status: "draft|bid_pending|bid_approved|open|closed|awarding|awarded|cancelled",
  parts: [{ partId, qty }], currency: "EUR",
  deadlineAt: ISODate, tz: "Asia/Kolkata", round: 1,
  bidList: [{ supplierId, addedBy, invitedAt, reminderSentAt, closedAt }],
  approvals: { bidList: { by, at } }, createdBy, version }

// quotes + quote_versions
{ _id, rfqId, supplierId, currentVersion: 3, status: "none|submitted|locked" }
{ _id, quoteId, rfqId, supplierId, version: 3, round: 1, documentId,
  lines: [{ partId, material, process, overhead, tooling, logistics, margin, unitPrice, currency }],
  submittedAt, submittedBy }                                    // immutable

// extractions
{ _id, documentId, quoteVersionId, status: "queued|running|done|failed",
  fields: [{ partId, name, value, confidence, flags: [{ code, reason }],
             source: "Sheet1!E7",
             correction: { value, by, at } }],                  // original kept beside correction
  docFlags: [...], attempts, error }

// comments (3D pins)
{ _id, rfqId, partId, supplierId, authorId, body, parentId,
  anchor: { nodePath: "Body/Door_L", local: [x,y,z], normal: [x,y,z] },
  modelHash, createdAt }

// audit_log
{ seq, at, actor: { id, role, supplierId }, action: "supplier.state.change",
  entity: { type, id }, before, after, ip, prevHash, hash }
```

## 3. Indexes (for the main screens)

| Screen / query | Index |
|---|---|
| Supplier's invitations | `rfqs: { "bidList.supplierId": 1, status: 1, deadlineAt: 1 }` |
| Buyer RFQ list | `rfqs: { createdBy: 1, status: 1, updatedAt: -1 }` |
| Quote grid for an RFQ | `quotes: { rfqId: 1, supplierId: 1 }` (unique) |
| Version history | `quote_versions: { quoteId: 1, version: -1 }` (unique) |
| Supplier's own quotes | `quotes: { supplierId: 1, rfqId: 1 }` |
| Pins for a part (buyer) | `comments: { rfqId: 1, partId: 1, supplierId: 1, createdAt: 1 }` |
| Supplier's pins | same index, filter always includes `supplierId` |
| Supplier list by state | `suppliers: { state: 1, name: 1 }` |
| Scheduler | `jobs: { status: 1, runAt: 1 }` |
| Audit by entity | `audit_log: { "entity.type": 1, "entity.id": 1, seq: 1 }` |
| Audit order | `audit_log: { seq: 1 }` (unique) |
| Documents | `documents: { supplierId: 1, rfqId: 1 }` |

## 4. Transactions (only where several writes must succeed together)

1. **Supplier state change:** update supplier state, write audit.
2. **RFQ transitions:** update RFQ status, write approval record, write audit, enqueue emails.
3. **Quote submit:** insert `quote_versions`, update `quotes.currentVersion`, write audit.
4. **Award approval:** award approved, winners set to Active, RFQ awarded, audit.
5. **Audit append:** read and bump `audit_head`, insert the entry (always inside the caller's transaction).

Everything else is single-document and atomic by itself. Updates use a `version` field (optimistic locking) so two buyers cannot overwrite each other.

## 5. Tamper-evident audit trail
- Each entry stores `hash = SHA-256(prevHash + canonical JSON of the entry)`.
- `audit_head` is updated with `findOneAndUpdate` inside the transaction, which also gives gap-free `seq` numbers.
- The API has no update or delete route. The database user for the API has `insert` and `find` on `audit_log`, not `update` or `remove`.
- `GET /audit/verify` recomputes the chain. A nightly job does the same and publishes the head hash to a separate log file, so a rewrite of the whole chain is also visible.
- Limit: someone with full database admin rights could rewrite everything. The nightly head hash kept outside the database is the defence.

## 6. Data flows (what is written, in order)

| Flow | Writes |
|---|---|
| Supplier changes state | `suppliers` (state, previousState), `audit_log` |
| Add supplier to bid list | check `suppliers.state` in (approved, active), then `rfqs.bidList`, `audit_log` |
| Manager approves bid list | re-check every supplier state, `rfqs` status, `approvals`, `audit_log` |
| Buyer sends RFQ | `rfqs` open, `jobs` (one email per supplier, reminder at deadline minus 24 h, close at deadline), `audit_log` |
| Supplier uploads workbook | file to store, `documents` (quarantined), scan, `jobs` (extract), `quote_versions` (pending), `quotes` pointer, `audit_log` |
| Extraction result arrives | `extractions` (fields, flags), `jobs` done, push update to buyer |
| Buyer corrects a field | `extractions.fields[].correction`, `quote_versions.lines` patched copy flagged `confirmed`, `audit_log` |
| Reminder fires | `jobs` claimed, `rfqs.bidList[].reminderSentAt`, email, `audit_log` |
| Deadline passes | `jobs` claimed, `rfqs` closed, `quotes` locked, `audit_log` |
| Award | `awards` pending, then approved: `suppliers` Active, `rfqs` awarded, `audit_log` |

## 7. Job claiming (used by the scheduler)
```js
jobs.findOneAndUpdate(
  { status: "queued", runAt: { $lte: now() } },
  { $set: { status: "running", lockedUntil: now()+60s, worker: id } },
  { sort: { runAt: 1 } })
```
Atomic, so many API replicas never run the same job twice. A job whose `lockedUntil` passed goes back to `queued`.
