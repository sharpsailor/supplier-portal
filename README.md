# Supplier Portal

A web portal where a vehicle maker's **buyers** and **suppliers** run RFQs (requests for quotation) end to end, and a **manager** approves the risky steps. Every step has a deadline or an approval, and every change is written to a tamper-evident audit log.

This README explains how to run it, how it is built, and why each technology was chosen. Longer design notes are in [`docs/`](docs/README.md).

## Contents
1. [Quick start](#quick-start)
2. [The big picture](#the-big-picture)
3. [Tech stack and why](#tech-stack-and-why)
4. [How the important parts work](#how-the-important-parts-work)
5. [Data model (database)](#data-model-database)
6. [Data flows](#data-flows)
7. [Infrastructure](#infrastructure)
8. [Project layout](#project-layout)
9. [Demo users and walkthrough](#demo-users-and-walkthrough)
10. [Testing](#testing)
11. [Configuration](#configuration)
12. [Status and known limits](#status-and-known-limits)

## Quick start
Needs Docker with Compose. Nothing else.

```
make up        # builds and starts mongo, api, docs, web (about 1 minute the first time)
```
Open http://localhost:8080 and sign in with a [demo user](#demo-users-and-walkthrough).

| Command | What it does |
|---|---|
| `make down` | Stop the stack (data kept) |
| `make reset` | Stop and wipe all data |
| `make seed` | Re-run the seed (safe to repeat) |
| `make test` | API tests on a throwaway MongoDB, then the Python tests |
| `make e2e` | Whole business flow against the live stack (42 checks) |
| `make logs` | Follow container logs |

`make up` and `make e2e` run in demo mode (`DEMO_MODE=true`). A plain `docker compose up` needs `JWT_SECRET` and `SERVICE_TOKEN` set (16+ characters, not the defaults) or `DEMO_MODE=true`. Otherwise the API refuses to start, by design.

## The big picture

```mermaid
flowchart LR
  B[Browser<br/>React app] -->|"/ static files<br/>/api/* proxied"| N[web<br/>nginx]
  N -->|HTTP /api| A[api<br/>Node + Express + TypeScript]
  A -->|Mongoose, transactions| M[(MongoDB<br/>replica set)]
  A -->|service token| D[docs<br/>Python + FastAPI]
  D -.->|read-only| F[(files volume)]
  A --> F
  A --- S((in-process<br/>scheduler))
```

Four containers, started by `docker-compose.yml`:

| Container | Role | Talks to |
|---|---|---|
| `web` | nginx serves the built React app and forwards `/api/` to the API | `api` |
| `api` | All business rules, login, audit log, scheduler | `mongo`, files, `docs` |
| `docs` | Document service (Excel reading is planned; only `/health` today) | `api`, files (read-only) |
| `mongo` | The database, run as a single-node replica set | nobody but `api` |

Two rules shape the design:
- **Only the API touches the database.** The document service has no database credentials, so a bug there cannot corrupt data.
- **The server decides, the browser shows.** The React app displays flags and error codes the API returns. It never re-implements a business rule.

## Tech stack and why

| Layer | Technology | Why it is here |
|---|---|---|
| Front end | **React 18 + TypeScript**, built with **Vite** | Typed components, fast builds. No UI library, no router, no state library: plain React and one `styles.css`, so there is little to learn. |
| Web server | **nginx** | Serves the static build and proxies `/api/` (up to 100 MB bodies for future uploads). One origin, so no CORS setup. |
| API | **Node 20, Express 4, TypeScript** | One typed codebase for rules, auth and audit. Express is small and well known. |
| Validation | **zod** | Every request body is checked at the edge; bad input gets a clear 4xx, not a crash. |
| Database | **MongoDB 7 (replica set) + Mongoose** | Quotes and RFQs are nested documents. A replica set is required for **multi-document transactions**, which the audit log and state changes depend on. |
| Login | **JWT** (1 hour) + **bcryptjs** | Stateless tokens carrying role and supplier id. Passwords are hashed, never stored. |
| Document service | **Python, FastAPI, openpyxl, rapidfuzz** | Reading supplier Excel workbooks (planned). Python has the best tools for this. |
| Tests | **Vitest + supertest** (API), **pytest** (Python), a **bash e2e script** | Tests hit a real MongoDB, not mocks, so transaction behaviour is real. |
| Packaging | **Docker Compose**, **Makefile**, **GitHub Actions** | One command to run, one to test. CI mirrors `make test`. |

Everything runs on your own machine or servers. No cloud services are called.

## How the important parts work

### 1. RFQ lifecycle (state machine)
An RFQ can only move along fixed steps. Each move is one function that checks the current status, changes it, and writes an audit entry in one transaction.

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> bid_pending: request approval
  bid_pending --> bid_approved: manager approves
  bid_pending --> draft: cancel approval
  bid_approved --> draft: cancel approval
  bid_approved --> open: buyer sends
  open --> closed: deadline (scheduler)
  closed --> open: negotiate another round
```

- Source: `api/src/rfqs.ts` (`move()` is the only code allowed to write `rfqs.status`).
- **Four-eyes rule:** the person who created an RFQ cannot approve its bid list.
- **Bid list rules:** at most 8 suppliers, each must be `approved` or `active`, checked again when approving and sending.
- Suppliers have their own machine: `candidate → approved → active`, and `blocked` (a manager can unblock back to the previous state). Source: `api/src/stateMachine.ts`.

### 2. Transactions and concurrency
`withTx()` (`api/src/tx.ts`) wraps MongoDB transactions. A state change, its audit entry and any queued job commit together or not at all. Conditions such as "status is still draft" and "bid list not full" sit inside the update itself, so two people clicking at once cannot overshoot a limit.

### 3. Audit log with a hash chain
Every action appends a row to `auditLog` (`api/src/audit.ts`). Each row stores the SHA-256 of the previous hash plus its own content, so editing or deleting an old row breaks every hash after it. A single `AuditHead` document is bumped inside each transaction, which makes concurrent writers take turns and keeps the sequence gap-free. If the main change rolls back, so does its audit row (covered by `auditRollback.test.ts`). The manager's **Audit** screen shows these as plain sentences.

### 4. Supplier isolation
Suppliers must never see each other's quotes. Three layers:
1. `requireAuth` ignores any `supplierId` a supplier sends; the id comes only from the signed token.
2. Supplier data goes through `repo.forSupplier(id)` (`api/src/repo.ts`), a data-access layer where every query is already scoped to that supplier.
3. `isolation.test.ts` sweeps **every registered route** and fails the build if a new route is not classified in `isolationAllowlist.ts`.

Quotes are also **sealed**: buyers see none until the RFQ is closed.

### 5. Scheduler and jobs
A `setInterval` loop inside the API (`api/src/scheduler.ts`, every 5 s) claims due rows from a `jobs` collection with an atomic `findOneAndUpdate`, runs the handler inside a transaction, and marks it done. Failures retry with exponential backoff, up to 5 attempts; a crashed worker's lock expires and the job is picked up again. This closes RFQs at their deadline without a separate queue service. A multi-instance deployment would still be safe because of the atomic claim.

### 6. Server clock
All time comes from one function, `now()` (`api/src/clock.ts`). In demo mode with `ENABLE_DEV_CLOCK=true`, a manager can advance a simulated clock, so you can watch a deadline pass without waiting. The create-RFQ form also uses server time, so a wrong laptop clock cannot set a bad deadline.

### 7. Safe by default
The API refuses to start without real secrets unless `DEMO_MODE=true`. That one flag controls demo users, dev secrets and the dev clock (`api/src/config.ts`).

## Data model (database)

MongoDB database `portal`. Arrows show which field points at which collection.

```mermaid
erDiagram
  USERS }o--o| SUPPLIERS : "supplierId (supplier users only)"
  RFQS }o--|| USERS : "createdBy"
  RFQS }o--o{ PARTS : "parts[].partId"
  RFQS }o--o{ SUPPLIERS : "bidList[].supplierId"
  QUOTES }o--|| RFQS : rfqId
  QUOTES }o--|| SUPPLIERS : supplierId
  QUOTE_VERSIONS }o--|| QUOTES : quoteId
  AUDIT_LOG ||--o| AUDIT_HEAD : "chain tip"
  USERS {
    string email UK
    string role "buyer / manager / supplier"
    string passwordHash
  }
  SUPPLIERS {
    string name UK
    string state "candidate / approved / active / blocked"
    string previousState
  }
  PARTS {
    string number UK
    string name
    string modelFile "3D model path"
  }
  RFQS {
    string number UK
    string status
    date deadlineAt
    int round
    array bidList "max 8"
  }
  QUOTES {
    int currentVersion
    string status "submitted / locked"
  }
  QUOTE_VERSIONS {
    int version
    array lines "unitPrice, leadTimeDays"
    date submittedAt
  }
  AUDIT_LOG {
    int seq UK
    string action
    string prevHash
    string hash
  }
  AUDIT_HEAD {
    int seq
    string hash
  }
  JOBS {
    string type
    string status "queued / running / done / failed"
    date runAt
    int attempts
  }
```

| Collection | Holds | Worth knowing |
|---|---|---|
| `users`, `suppliers`, `parts` | People, companies, catalogue | `supplierId` on a user is what ties a login to one supplier |
| `rfqs` | The request, its bid list and approval | Status changes only through `move()` |
| `quotes` + `quote_versions` | One quote per supplier per RFQ, and its history | Versions are **insert-only**; a re-quote adds a version, never edits one |
| `audit_log` + `audit_head` | Hash-chained history of every action | Written in the same transaction as the change |
| `jobs` | Scheduler work queue | Claimed atomically, retried with backoff |
| `settings` | Small key/value (simulated clock offset) | |

Indexes that matter: unique `(rfqId, supplierId)` on quotes, unique `(quoteId, version)` on versions, `(status, runAt)` on jobs for the scheduler scan, and `(entity.type, entity.id, seq)` on the audit log.

## Data flows

### Flow 1: from RFQ to compared quotes
```mermaid
sequenceDiagram
  actor B as 🧑‍💼 Buyer
  actor M as 🛡️ Manager
  actor S as 🏭 Supplier
  participant API as ⚙️ API
  participant DB as 🗄️ MongoDB
  participant SCH as ⏱️ Scheduler
  B->>API: create RFQ, add suppliers, request approval
  API->>DB: rfqs (draft → bid_pending) + audit
  M->>API: approve bid list
  API->>DB: rfqs (bid_approved) + audit
  B->>API: send RFQ
  API->>DB: rfqs (open) + audit
  S->>API: submit quote (own invitations only)
  API->>DB: quotes + new quote_version + audit
  SCH->>DB: deadline passed? close RFQ (closed) + audit
  B->>API: compare quotes
  API->>DB: read all versions (sealed until now)
  API-->>B: grid with lowest price per line
```

### Flow 2: what happens inside one request
```mermaid
flowchart LR
  R[📨 HTTP request] --> A{🔑 JWT valid?}
  A -- no --> E1[401]
  A -- yes --> RL{👤 role allowed?}
  RL -- no --> E2[403]
  RL -- yes --> Z[🧾 zod validates body]
  Z -- bad --> E3[422]
  Z -- ok --> T[(🔒 start transaction)]
  T --> RULE[📏 rule check<br/>state machine, conditions]
  RULE -- illegal --> E4[409 and rollback]
  RULE -- ok --> W[✍️ write change]
  W --> AU[🧮 append audit row<br/>hash of previous + this]
  AU --> C[✅ commit]
  C --> OK[200 / 201 JSON]
```
If any step throws, the transaction aborts and **nothing** is saved, including the audit row.

### Flow 3: the scheduler loop
```mermaid
flowchart LR
  TICK[⏱️ every 5 s] --> CLAIM[claim one due job<br/>atomic findOneAndUpdate]
  CLAIM -- none --> TICK
  CLAIM --> RUN[run handler in a transaction]
  RUN -- ok --> DONE[job = done]
  RUN -- error --> RETRY{attempts < 5?}
  RETRY -- yes --> BACK[requeue with backoff<br/>10s, 20s, 40s ...]
  RETRY -- no --> FAIL[job = failed]
  DONE --> TICK
  BACK --> TICK
  FAIL --> TICK
```

## Infrastructure

### What runs today (`docker compose up`)
```mermaid
flowchart TB
  U[🌐 Browser] -->|":8080"| WEB
  subgraph HOST["🖥️ One machine, Docker Compose"]
    WEB["web 📦<br/>nginx + React build"]
    API["api 📦<br/>Node 20 + scheduler<br/>:3000 internal"]
    DOCS["docs 📦<br/>FastAPI :8000 internal"]
    MONGO[("mongo 🗄️<br/>7.0, replica set rs0")]
    V1[["files volume 📁"]]
    V2[["mongo-data volume 💾"]]
    WEB -->|"/api/"| API
    API --> MONGO
    API -->|"service token"| DOCS
    API --- V1
    DOCS -.->|read-only| V1
    MONGO --- V2
  end
```
- Only port **8080** is published. `api`, `docs` and `mongo` are reachable only on the internal Compose network.
- Start order is enforced with health checks: `mongo` (initiates the replica set itself) → `api` → `web`.
- Two named volumes keep data across `make down`; `make reset` deletes them.

### Planned production design (not built; see [`docs/04-INFRA.md`](docs/04-INFRA.md))
```mermaid
flowchart LR
  SUP[🏭 Suppliers<br/>internet] -->|443| EDGE
  STAFF[🧑‍💼 Staff<br/>corporate network] --> APP
  subgraph DMZ["🟠 Edge zone"]
    EDGE[Reverse proxy + WAF<br/>TLS 1.3, rate limits]
  end
  subgraph APP["🟢 Application zone (k3s)"]
    W[web] --- A[api x2+] --- D[docs]
    AV[ClamAV]
  end
  subgraph DATA["🔵 Data zone"]
    M[(MongoDB<br/>3-node replica set)]
    MIN[(MinIO files)]
  end
  subgraph AI["🟣 AI zone"]
    G[GPU model server]
  end
  EDGE -->|443 only| APP
  A --> M
  A --> MIN
  D --> G
  A --> AV
```
| Concern | Plan |
|---|---|
| Zones | Suppliers only ever reach the edge; the data zone accepts connections from the application zone only |
| Orchestration | k3s with rolling updates |
| Backups | Mongo daily snapshot + 15-minute oplog archive (RPO 15 min, RTO 4 h); restore tested quarterly |
| Monitoring | Prometheus, Grafana, Loki; alerts on job queue age, error rate, replication lag |
| Releases | CI builds images, exported as a tarball for sites with no internet, rollback = redeploy previous tag |
| On-prem only | No public cloud and no hosted AI |

## Project layout
```
api/            Express + TypeScript + Mongoose. The only service that talks to MongoDB
  src/app.ts, routes.ts, supplierRoutes.ts    HTTP routes (staff and supplier)
  src/rfqs.ts, stateMachine.ts, awards.ts     Business rules
  src/repo.ts                                 Supplier-scoped data access
  src/audit.ts, tx.ts, clock.ts               Audit chain, transactions, time
  src/scheduler.ts, jobs.ts, handlers.ts      Background jobs
  src/models.ts, seed.ts, config.ts           Schemas, demo data, settings
  tests/                                      Vitest suites
docs-service/   FastAPI, no database access
web/            React + Vite, served by nginx
  src/staff.tsx, manager.tsx, supplier.tsx    One screen set per role
  src/api.ts, ui.tsx, styles.css              API client, shared bits, styling
scripts/e2e.sh  Business flow against the live stack
docs/           Design docs (HLD, database, LLD, infra, testing, data flow)
```

## Demo users and walkthrough
Demo users exist only when `DEMO_MODE=true` (set by `make up`). Password for all: `demo1234`.

| Email | Role | Supplier state |
|---|---|---|
| buyer@demo.test | buyer | |
| manager@demo.test | manager | |
| alpha@demo.test | supplier | candidate |
| bravo@demo.test | supplier | approved |
| charlie@demo.test | supplier | active |
| delta@demo.test | supplier | blocked (was approved) |

The seed also adds part `P-1001` with a 3D model: Cesium Milk Truck, (c) 2017 Cesium, CC BY 4.0, from the Khronos glTF-Sample-Assets repo.

1. Sign in as manager@demo.test. Suppliers screen: move candidate suppliers to approved (bravo and charlie already are).
2. Sign out, sign in as buyer@demo.test. RFQs, then Create RFQ: pick the part, quantity, currency and a deadline.
3. On the new RFQ, add suppliers under Build the bid list, then Request bid list approval.
4. Sign in as manager@demo.test. Approvals: approve the bid list (the creator cannot approve their own).
5. Back as buyer, open the RFQ and use Send RFQ, then Confirm send.
6. Sign in as bravo@demo.test or charlie@demo.test. My invitations: open the RFQ and submit a quote.
7. At the deadline the scheduler closes the RFQ and sealed quotes become visible (with `ENABLE_DEV_CLOCK=true` a manager can advance the clock).
8. As buyer, open the closed RFQ: the comparison grid tags the lowest price per line.
9. Optional: Negotiate another round with chosen suppliers and a new deadline.
10. As manager, open Audit to see every step recorded.

Each RFQ page shows a "Next step" line for what to do now.

## Testing
- `make test` starts a disposable MongoDB replica set in Docker, runs the Vitest suites (state machine, isolation sweep, quotes, negotiate, scheduler jobs, audit rollback, clock, config, seed), then the Python tests in the `docs` container.
- `make e2e` drives the full flow over HTTP against the running stack.
- CI note: `.github/workflows/ci.yml` uses `actions/checkout`; the self-hosted runner must mirror that action internally (no external access on-prem).

## Configuration
| Variable | Meaning |
|---|---|
| `DEMO_MODE` | `true` allows dev secrets, seeds demo users. Off in real use. |
| `JWT_SECRET`, `SERVICE_TOKEN` | Required (16+ chars, non-default) when not in demo mode |
| `BOOTSTRAP_MANAGER_EMAIL`, `BOOTSTRAP_MANAGER_PASSWORD` | Creates the first manager once, only if no staff user exists |
| `ENABLE_DEV_CLOCK` | With `DEMO_MODE`, lets a manager advance a simulated clock |
| `MONGO_URL`, `FILES_DIR`, `PORT`, `WEB_PORT` | Connection string, file folder, API port, public port (default 8080) |

See `.env.example`.

## Status and known limits
Done: compose stack, MongoDB replica set, roles and login, seed, state machines, RFQ flow (create, bid list, approval, send, quote, close, compare, negotiate), isolation tests, scheduler, audit log, e2e script, per-role screens.

Known limits:
- Not built: Excel extraction (the docs service only has `/health`), 3D viewer, file upload, comments, real-time updates, `/audit/verify`.
- `GET /rfqs` returns at most 200 RFQs, oldest deadline first.
- The manager approval queue makes one detail call per pending RFQ.
- Compare totals sum only the lines a supplier quoted, so a partial quote can look cheaper.
- No automated UI tests; the UI has had a limited manual pass only.
