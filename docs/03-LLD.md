# Low-Level Design

## 1. Repository layout
```
supplier-portal/
  docker-compose.yml  Makefile  .env.example
  api/src/
    app.ts  server.ts
    config/            env, clock
    auth/              jwt, password, roles middleware
    modules/
      suppliers/       routes, service, stateMachine.ts
      rfqs/            routes, service, rfqMachine.ts, bidList.ts
      quotes/          routes, service
      documents/       routes, storage.ts, scan.ts
      extractions/     routes (incl. internal callback)
      comments/        routes
      audit/           audit.ts (append, verify)
      jobs/            scheduler.ts, handlers/
    db/                models, repo.ts (scoped queries), tx.ts
  docs-service/app/    main.py, extract.py, mapping.py, validate.py, tests/
  web/src/             routes/, features/, three/, i18n/
  scripts/             e2e.sh, seed.ts
  samples/             template.xlsx, clean.xlsx, renamed.xlsx, messy.xlsx
```

## 2. Supplier state machine
One table, one function. No other code writes `suppliers.state`.

| From \ To | candidate | approved | active | blocked |
|---|---|---|---|---|
| candidate | no | manager approves registration | no | manager |
| approved | no | no | award approved (system) | manager |
| active | no | no | no | manager |
| blocked | no | manager unblock, only back to `previousState` | same rule | no |

```ts
const allowed = { candidate:["approved","blocked"], approved:["active","blocked"],
                  active:["blocked"], blocked:[/* previousState only */] };
function transition(s, to, actor) {
  requireRole(actor, to==="active" && s.state!=="blocked" ? "system" : "manager"); // 403 first, even for illegal moves
  if (!allowed[s.state].includes(to) && !(s.state==="blocked" && to===s.previousState))
    throw new AppError(409, "ILLEGAL_TRANSITION", `${s.state} -> ${to} is not allowed`);
  // inside one transaction: updateOne({_id, state: from}) (matchedCount 0 = 409) + audit.append(...)
}
```
The Approve and Send eligibility re-check is not serialised against a concurrent block: a supplier blocked in the same instant may be missed. Accepted, the window is milliseconds.

Errors are clear: `409 ILLEGAL_TRANSITION: candidate -> active is not allowed`.

## 3. RFQ machine
`draft -> bid_pending -> bid_approved -> open -> closed -> awarding -> awarded`, plus `cancelled` from any state before `awarded`.

| Transition | Who | Guard |
|---|---|---|
| draft to bid_pending | buyer | has at least 1 part and 1 supplier |
| bid_pending to bid_approved | manager (not the buyer who built it) | every supplier is Approved or Active now |
| bid_approved to open (send) | buyer | re-check suppliers again, deadline in the future |
| open to closed | scheduler | `now >= deadlineAt`. `deadlineAt` is a UTC instant; `tz` is an optional, validated IANA display name and is not used to compute anything |
| closed to open (negotiate) | buyer | RFQ is closed; chosen suppliers are a non-empty subset of the bid list; new deadline is after `now()`. Sets `round += 1`, `roundSupplierIds`, `deadlineAt`; queues a new `close_rfq` job and `send_email` jobs for the chosen suppliers only; one audit entry |
| closed to awarding | buyer | at least one submitted quote |
| awarding to awarded | manager | award valid, shares total 100% |

Bid-list rule is enforced in three places: when adding, when approving, when sending. A supplier blocked in between is caught.

Negotiation rounds: buyer opens a new round for chosen suppliers, which reopens submission with a new deadline for them only. Each submit creates a new `quote_versions` row.

## 4. API surface (main routes)

| Method and path | Roles | Notes |
|---|---|---|
| `POST /auth/login` | all | returns JWT (15 min) and refresh token |
| `GET /suppliers`, `GET /suppliers/:id` | buyer, manager | `GET /suppliers` adds `state`, `previousState`, `moves` (legal manager moves, from `movesFor()` in `stateMachine.ts`, same table as `transition()`). `moves` is a UI hint; the server still returns 409 `ILLEGAL_TRANSITION` |
| `GET /rfqs?status=` | buyer, manager | list, deadline ascending (nulls last), cap 200, `quotesReceived` from one aggregate |
| `GET /rfqs/:id` | buyer, manager | parts, bid list, approvals, `canSend`, `canApprove` (UI hints only; POST routes enforce) |
| `POST /suppliers/:id/transition` | manager | body `{ to }` |
| `POST /rfqs` | buyer | |
| `POST /rfqs/:id/bidlist` | buyer | rejects non-eligible suppliers |
| `POST /rfqs/:id/approve-bidlist` | manager | |
| `POST /rfqs/:id/send` | buyer | queues email, reminder and close jobs in the same transaction |
| `POST /rfqs/:id/negotiate` | buyer | body `{ supplierIds, deadlineAt }`, closed to open |
| `POST /me/rfqs/:rfqId/quote` | supplier | JSON body, returns 201 `{ version, status }` |
| `GET /me/quotes/:rfqId`, `GET /me/quotes/:rfqId/versions` | supplier | own only |
| `GET /me/invitations`, `GET /me/invitations/:rfqId` | supplier | own invitations only. Each part is `{ partId, number, name, qty }` |
| `POST /rfqs/:id/quote/upload` | supplier | multipart, returns 202 and a status link |
| `GET /me/quotes/:rfqId/versions` | supplier | own only |
| `GET /rfqs/:id/compare` | buyer, manager | sealed: status is checked first, 409 `RFQ_NOT_CLOSED` unless closed, awarding or awarded (the 409 carries no bid data). Current versions only, every bid-list supplier listed (`none` has `total: null`), `lowestPerLine` is an array per line (ties). No flags yet |
| `PATCH /extractions/:id/fields/:fid` | buyer | stores correction beside original |
| `POST /rfqs/:id/award` | buyer | |
| `POST /awards/:id/approve` | manager | |
| `GET/POST /rfqs/:id/parts/:pid/comments` | buyer (all threads), supplier (own thread) | |
| `GET /files/:documentId` | owner supplier, buyer, manager | streamed, never a path |
| `GET /audit`, `GET /audit/verify` | manager | each entry also has `actorName` (user name, `Scheduler` for the scheduler, else null) |
| `GET /rfqs`, `GET /rfqs/:id` | buyer, manager | also `approvedByName` (null if unknown); detail adds `approvals.bidList.byName` |
| `POST /dev/clock/advance` | manager, dev mode only | body `{ hours }`, simulated clock |
| `POST /internal/extractions/:jobId` | document service only | service token, not exposed at the edge |

## 5. Supplier isolation (enforced in code, not by convention)
1. `supplierId` comes only from the verified token (`req.user.supplierId`). Any `supplierId` in URL or body is ignored or rejected.
2. All supplier-facing reads go through `repo.forSupplier(supplierId)`, which adds `{ supplierId }` (or `bidList.supplierId`) to every filter. There is no supplier route that calls the unscoped repo. A lint rule and a test list every route and its repo.
3. Other suppliers' resources return `404`, not `403`, so IDs cannot be guessed.
4. Files: the API looks up `documents` by ID and checks the owner before streaming. Storage keys are random and prefixed by supplier ID. Nothing is served by path.
5. Comments: stored with `supplierId` as the thread owner. Supplier queries always filter on it. Buyer queries group by it.
6. WebSocket / SSE channels are named per supplier and joined only from the token.
7. Responses never include other suppliers' fields. The compare route is buyer or manager only, and the supplier DTO has a separate type.

## 6. Deadline scheduler
In-process loop in the API, every 5 s:
1. Claim due jobs atomically (see database doc, section 7).
2. Run the handler: `send_email`, `reminder` (deadline minus 24 h), `close_rfq`, `extract_dispatch`, `escalate`.
3. On success mark `done`. On failure back off and retry up to N times, then `failed` and alert.
4. Every handler writes its audit entry in the same transaction as its state change.

Clock: `now()` reads `settings.clock.offset`. `POST /dev/clock/advance { hours }` bumps the offset. The scheduler, deadline checks and the UI all use `now()`. The route answers `403` unless `ENABLE_DEV_CLOCK=true` and `DEMO_MODE=true` (both are required).

Time rules (design in Part B): store UTC instants plus the RFQ's time zone name. Show times in the user's time zone with the deadline's zone also shown. Working days use a holiday calendar for the buyer's plant.

## 7. Document service

Request (API to service), returns `202`:
```json
{ "jobId": "...", "fileKey": "suppliers/s1/abc.xlsx", "template": "cost-v1",
  "rfqCurrency": "EUR", "partIds": ["P-1001"], "callbackUrl": "http://api/internal/extractions/..." }
```
Callback (service to API), idempotent by `jobId`:
```json
{ "jobId": "...", "status": "done",
  "fields": [{ "partId": "P-1001", "name": "tooling", "value": null, "confidence": 0.0,
               "flags": [{ "code": "MISSING_VALUE", "reason": "Cell E7 is empty" }], "source": "Costs!E7" }],
  "docFlags": [] }
```
Pipeline:
1. Open workbook (`openpyxl`, read-only, values not formulas). Find the sheet and header row by scoring candidate rows against the template header list.
2. Map columns by header: normalise text, synonym table (`"mat. cost" -> material`), then `rapidfuzz` match. Score at or above 90 maps. 70 to 89 maps with flag `LOW_CONFIDENCE_HEADER`. Below 70 is `UNMAPPED_COLUMN`.
3. Read each part row. Parse numbers (decimal commas, currency symbols).
4. Validate and flag: `MISSING_VALUE`, `NOT_NUMERIC`, `TOTAL_MISMATCH` (sum of parts differs from total by more than 0.5%), `CURRENCY_MISMATCH` (differs from RFQ), `UNKNOWN_PART`.
5. Confidence per field = header match score times parse certainty. Any flag also sets a human-readable reason.
6. PDF scans (plus item): OCR, then a vision-language model returns the same field schema. All fields are marked `source: "ai"` and always need buyer confirmation.

The service never writes to the database and never decides anything. It only suggests.

## 8. Front end
- Routes: `/rfqs`, `/rfqs/:id` (bid list, approvals), `/rfqs/:id/compare`, `/supplier/invitations`, `/supplier/rfqs/:id`.
- Server state: TanStack Query. Live updates: SSE or WebSocket event invalidates the matching query.
- Grid: TanStack Table with row virtualisation. Server-side paging for lists above 200 rows. Flagged cells have a coloured border and a reason tooltip. Edit in place, send a `PATCH` per cell.
- Forms: react-hook-form with zod schema, autosave draft every few seconds to `PATCH /drafts/:id`.
- i18n: react-i18next, JSON per language, `Intl.DateTimeFormat` and `Intl.NumberFormat` for dates and money. CJK font loaded on demand.
- Six-click path to send an RFQ: RFQ list (1) > open RFQ (2) > Send (3) > Confirm (4). Bid list approved earlier by the manager.

## 9. 3D viewer
- Scene: `<Canvas frameloop="demand">`, glTF through `useGLTF` with Meshopt and KTX2 decoders, `<Bounds>` for fit to view, `OrbitControls`.
- Quality tier at start: GPU string and a 20-frame probe. Low tier: lowest LOD, pixel ratio 1, no shadows. `PerformanceMonitor` adjusts.
- Pin creation: raycast on click gives mesh and hit point. Store `nodePath` (mesh name path from the scene root), `local` (hit point converted to that mesh's local space) and `normal`. Not the world position, not the triangle index, because both change between LODs.
- Pin drawing: pins are children attached to their mesh, so they move with the model. `<Html occlude>` hides pins behind the part.
- Select a comment in the list: compute the pin's world position, animate the camera to look at it.
- Model changes: if `modelHash` differs, the pin is shown as "needs review".
- The viewer reads comments from a separate query. Status changes elsewhere on the page do not re-render the canvas, because canvas state lives outside React state.
