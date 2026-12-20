# Testing Plan

Goal: prove the rules the client cares about (state changes cannot be bypassed, a supplier never sees another supplier's data, deadlines behave, the buyer stays in control of AI results), and prove the whole stack starts and works from a clean clone.

## 1. Test layers

| Layer | Tool | Scope | Runs |
|---|---|---|---|
| Unit | Vitest, Pytest | state machines, validators, hash chain, header mapping | every save, CI |
| API integration | Vitest + supertest, real MongoDB replica set in Docker | routes, roles, transactions, isolation | CI |
| Contract | zod schemas shared by API and tests, Pytest on the callback payload | API to document service messages | CI |
| End to end | `scripts/e2e.sh` against the compose stack | the full business flow | CI, before submit |
| UI | Playwright (a few key paths) | login, send RFQ click count, grid edit, pin and comment | CI if time allows |
| Non-functional | k6 (load), manual 3D measurements | peak upload, viewer speed | before submit |

Use a real MongoDB in tests, not a mock. Transactions and indexes behave differently in mocks.

## 2. Test cases by area

### 2.1 Supplier state machine (required)
| ID | Case | Expect |
|---|---|---|
| SM1 | every legal move: candidate>approved, approved>active, any>blocked | allowed, audit entry written |
| SM2 | every illegal move (all other pairs, including self moves) | 409 `ILLEGAL_TRANSITION` with from and to in the message |
| SM3 | blocked > previous state by manager | allowed |
| SM4 | blocked > a different state | 409 |
| SM5 | buyer or supplier tries a manager move | 403 |
| SM6 | two moves at the same time on one supplier | one succeeds, other gets 409 (version check) |
| SM7 | state field sent in a generic update body | ignored, state unchanged |

### 2.2 Bid list rule (required)
| ID | Case | Expect |
|---|---|---|
| BL1 | add Approved and Active supplier | ok |
| BL2 | add Candidate or Blocked supplier | 422 with the supplier named |
| BL3 | supplier blocked after being added, then manager approves list | approval rejected |
| BL4 | supplier blocked after approval, then buyer sends | send rejected |
| BL5 | buyer who built the list tries to approve it | 403 (only a manager approves) |
| BL6 | add same supplier twice | rejected or ignored, one entry |

### 2.3 Supplier isolation (required, most important)
Run as supplier A against supplier B's data:
| ID | Case | Expect |
|---|---|---|
| IS1 | GET B's invitation by ID | 404 |
| IS2 | GET B's quote and versions by ID | 404 |
| IS3 (DEFERRED) | GET B's uploaded file by document ID | 404 |
| IS4 (DEFERRED) | GET or POST comments on B's thread | 404, nothing written |
| IS5 | `supplierId` of B in the request body or query | ignored, A's data returned or request rejected |
| IS6 | A's token on buyer routes (compare, audit) | 403 |
| IS7 | ID guessing: sequential and random IDs | always 404, same response time class |
| IS8 | list routes | only A's rows, count matches seed |
| IS9 (DEFERRED) | real-time channel for B | cannot subscribe |
| IS10 | RFQ A was not invited to | 404 |
| IS11 | the compare response or any DTO | contains no other supplier's name or price |
| **Route sweep** | a test walks every registered route and fails if a supplier-reachable route is not on the isolation list | |

Until `GET /rfqs/:id/compare` exists, IS6 and IS11 run against the invitation routes and other staff routes.

### 2.4 RFQ and quotes
| ID | Case | Expect |
|---|---|---|
| Q1 | submit then revise twice | 3 versions kept, `currentVersion` = 3, earlier ones unchanged |
| Q2 | edit or delete a past version | no such route, direct DB update blocked in tests by model |
| Q3 | submit after deadline | 409 `RFQ_CLOSED` |
| Q4 | submit before RFQ is open | 409 |
| Q5 | negotiation round opened for one supplier | only that supplier can submit (others 403) |
| Q6 | negotiate guards: empty list, supplier not on bid list, past deadline, RFQ not open-closed, buyer only | 400 / 422 / 409 / 403, nothing written |
| Q7 | body is strict, `supplierId` in body ignored, `none` status is never stored | 400, own row only |

### 2.5 Deadlines and clock
| ID | Case | Expect |
|---|---|---|
| D1 | advance clock to deadline minus 24 h | one reminder per supplier, audit entry, email job |
| D2 | advance again | no second reminder |
| D3 | advance past deadline | RFQ closed, quotes locked, audit entry |
| D4 | two workers (tick calls) in one process against one database; the claim is atomic | each job runs once. Two real API processes are not tested |
| D5 | restart during a job (kill the API) | job recovered after lock expiry |
| D6 | clock advance in production mode | refused |
| D7 | deadline in another time zone, around a daylight change; invalid zone name | scheduler closes at the stored UTC instant (the test does not prove zone or daylight maths; `tz` is display only); 422 `INVALID_TZ` at send |
| D8 | advancing the simulated clock | held job locks do not expire (locks use real time) |
| D9 | job fails | retried with backoff 10 s x 2^(n-1), `failed` after 5 attempts, error kept |
| D10 | `send_email` handler | writes only `{to, subject, body}` to the job result; no mail library, no network |
| D11 | clock offset | persisted in `settings`, loaded at boot, re-read each tick, audit entry with actor and ip |

### 2.6 Audit log
| ID | Case | Expect |
|---|---|---|
| A1 | every state change, approval, send, award | one entry each, with actor and before/after |
| A2 (DEFERRED: `/audit/verify` not built) | verify endpoint on clean data | ok |
| A3 (DEFERRED: `/audit/verify` not built) | change one stored entry directly in the DB | verify reports the exact `seq` |
| A4 (DEFERRED: `/audit/verify` not built) | delete an entry | verify reports the gap |
| A5 | supplier or buyer calls audit routes | 403 |
| A6 | change fails mid-transaction (audit write, or the job insert on send) | no audit entry, no jobs, no state change |

Note: `scripts/e2e.sh` and `.github/workflows/ci.yml` exist. Tested in `api/tests` now: Q1 to Q5 and D1 to D7 (D8 to D11 and Q6, Q7 have no test id in the files yet).

### 2.7 Document service (required, 3 sample workbooks)
| Sample | Content | Expected result |
|---|---|---|
| `clean.xlsx` | template, all values valid | all fields mapped, confidence high, no flags |
| `renamed.xlsx` | columns reordered, headers renamed ("Raw material", "Mfg process", "OH") | all columns mapped to template, no value flags, low-confidence header flag only where match score is under 90 |
| `messy.xlsx` | part 2 has empty tooling, part 3 total does not equal the sum, currency is USD while RFQ is EUR, one non-numeric cell | flags: `MISSING_VALUE` (part 2 tooling), `TOTAL_MISMATCH` (part 3), `CURRENCY_MISMATCH` (document), `NOT_NUMERIC` (that cell) |

Extra cases: empty file, wrong file type, password-protected workbook, extra sheets, hidden columns, merged header cells, decimal commas, 1,000 rows. Each returns a clear `failed` reason, never a crash. The assertion in the tests is the exact list of flag codes and cells, not just "some flags".

Buyer control: a flagged field cannot be confirmed without a value or an explicit "accept as is". A correction keeps the original value beside it. Both are visible in the audit log.

### 2.8 Files and security
| ID | Case | Expect |
|---|---|---|
| F1 | upload EICAR test file | quarantined, never downloadable, buyer notified |
| F2 | wrong extension or mime, oversized file | rejected |
| F3 | path tricks in file name | stored under a random key |
| S1 | expired or tampered JWT | 401 |
| S2 | login brute force | lockout after N tries |
| S3 | injection strings in all text fields (`$ne`, script tags) | stored safely, never executed |
| S4 | internal callback route from the edge | not reachable. Wrong service token gives 401. |

### 2.9 3D viewer and comments
| ID | Case | Expect |
|---|---|---|
| V1 | model loads, orbit, zoom, fit to view | works |
| V2 | create a pin, move the camera, reload page | same surface point both times |
| V3 | scale or rotate the model | pin stays on the same spot of the part |
| V4 | swap LOD | pin position unchanged |
| V5 | select a comment in the list | camera focuses on the pin |
| V6 | pin on the back side | hidden when occluded |
| V7 | buyer sees every supplier thread, supplier sees only its own | per the isolation tests, plus UI check |
| V8 | 20 live status updates a second while orbiting | no frame drop beyond 10% |
| V9 | slow network (throttled to 1.5 Mbps) | low LOD shows first, no blank screen |
Report in README: load time, triangle count, frame rate, and on which hardware (integrated and discrete GPU).

### 2.9b Staff dashboard routes (`tests/staffViews.test.ts`)
| ID | Case | Expected |
|---|---|---|
| UI1 | supplier token on `GET /rfqs`, `/rfqs/:id`, `/rfqs/:id/compare`, `/suppliers` | 403 on all four; route sweep fails if one is unguarded |
| UI2 | compare while draft, bid_pending, bid_approved, open, cancelled | 409 `RFQ_NOT_CLOSED`, no bid data in body; 200 once closed, awarding or awarded; ties in `lowestPerLine`; none supplier listed |
| UI3 | `canSend` / `canApprove` truth table incl. createdBy; forcing the action with the flag false | same 409 / 403 as without the UI; `moves` match the legal table, illegal move still 409 |
| UI4 | list sort (deadline asc, nulls last), status filter, cap 200, `quotesReceived` | as stated |

UI1 to UI3 are machine-verified at the API. The screens that use them are not machine-verified (manual check).

### 2.10 Front end and usability
- Count clicks from the RFQ list to a sent RFQ with a Playwright script. The script fails if the count goes above 6.
- Grid with 5,000 rows scrolls without long frames (virtualised).
- Form drafts survive a page reload (autosave).
- Language switch changes labels, dates and money formats. CJK text is not cut off.

## 3. End-to-end script (`scripts/e2e.sh`)
1. `docker compose up -d --wait`, check seed.
2. Buyer logs in. Creates RFQ for the seeded part.
3. Adds a Candidate supplier: expects rejection. Adds 2 valid suppliers: ok.
4. Manager approves. Buyer sends. Check invitations and email jobs.
5. Supplier 1 uploads `messy.xlsx`. Poll until `done`. Check the 4 flags.
6. Buyer corrects flags. Original values still stored.
7. Supplier 1 revises (version 2). Supplier 2 uploads `clean.xlsx`.
8. Supplier 2 tries to read supplier 1's quote, file and comments: all 404.
9. Advance clock to deadline minus 24 h: reminder once. Advance past deadline: RFQ closed, new upload rejected.
10. Manager reads the audit log, verify returns ok.
11. Kill the docs container, upload again: upload accepted, status "queued". Restart docs: job completes.
12. Exit code is non-zero on the first failed check.

## 4. Load and failure tests
- **Peak:** k6 sends 40 suppliers uploading 10 MB workbooks over 30 minutes, plus 200 users browsing. Targets: API p95 under 1 s, no failed uploads, queue empties within 10 minutes after the burst.
- **Document service outage:** stop `docs` for 30 minutes during the peak test. Expect uploads accepted, jobs queued, queue drains after restart, no duplicate extractions.
- **Mongo failover:** stop the primary. API recovers within 30 s, no lost audit entries.

## 5. Extraction accuracy report
- Measure per field: exact match rate against known answers on the sample set (clean, renamed, messy plus extra workbooks).
- Also measure flag quality: did we flag every wrong value (recall), and how many flags were false alarms (precision).
- Report separately for rule-based Excel reading and for AI reading of scans.
- Track a small set of real-style workbooks over time. A change to mapping rules must not lower the numbers.

## 6. CI pipeline
1. Lint and type check (API, web, Python).
2. Unit tests (all three codebases).
3. API integration tests against a MongoDB replica set service.
4. Build images.
5. `make e2e` on the compose stack.
6. Publish test report and coverage. Fail below 80% on state machine, isolation, audit and validator code (not a global target).

## 7. Exit criteria before submitting
- All required tests pass from a clean clone with only `docker compose up` and `make test`.
- The isolation route sweep is green.
- `e2e.sh` passes twice in a row.
- The README states the click count and the 3D measurements.
- Known gaps are listed honestly in the README.

## 8. Traceability to the brief
| Brief requirement | Tests |
|---|---|
| C1.2 illegal transitions rejected | SM1 to SM7 |
| C1.3 bid list rule, versions kept | BL1 to BL6, Q1 to Q5 |
| C1.4 supplier isolation | IS1 to IS11, route sweep |
| C1.5 reminder and close, simulated clock | D1 to D7 |
| C1.6 audit log, manager only | A1 to A6 |
| C2.3 and C2.5 extract, map, validate, 3 samples | section 2.7 |
| C2.4 corrections stored next to originals | section 2.7, e2e step 6 |
| C3.4 pins, per-supplier threads | V1 to V7, IS4 |
| C3.5 six clicks | section 2.10 |
| C3.6 README numbers | V1, V8, V9 |
