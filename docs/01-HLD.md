# High-Level Design: Supplier Portal

Status: draft for discussion. Numbers come from the brief unless marked *(assumption)*.

## 1. What we are building

One web portal where buyers and suppliers of a vehicle manufacturer run supplier onboarding, RFQs and awards. Every step is time-limited and audited. A document service reads supplier workbooks, and a 3D viewer lets both sides comment on parts. Everything runs on the client's own servers.

## 2. System context and trust zones

```mermaid
flowchart LR
  subgraph Internet["Supplier side (outside)"]
    SB[Supplier browser]
  end
  subgraph DMZ["Supplier-facing edge (DMZ)"]
    EDGE[Reverse proxy + WAF<br/>TLS 1.3, rate limits]
  end
  subgraph APP["Client network: application zone"]
    WEB[Web app static files<br/>nginx]
    API[API<br/>Node + Express + TS<br/>in-process scheduler]
    DOC[Document service<br/>Python + FastAPI]
    SCAN[ClamAV]
  end
  subgraph DATA["Client network: data zone"]
    MONGO[(MongoDB<br/>replica set)]
    FILES[(File store<br/>MinIO / volume)]
  end
  subgraph AI["Client network: AI zone"]
    VLM[Model server<br/>vLLM on GPU]
  end
  subgraph CORE["Client internal systems"]
    OIDC[Directory / OIDC]
    PLM[PLM]
    ERP[ERP]
    SMTP[Mail relay]
  end
  SB -- HTTPS --> EDGE
  EDGE -- HTTPS --> WEB
  EDGE -- HTTPS /api --> API
  EB[Staff browser] -- HTTPS --> API
  API -- mongodb TLS --> MONGO
  API -- S3 / file I/O --> FILES
  API -- HTTP + service token --> DOC
  DOC -- HTTP callback --> API
  DOC -- read file --> FILES
  DOC -- HTTP --> VLM
  API -- TCP clamd --> SCAN
  API -- OIDC --> OIDC
  API -- HTTPS read-only --> PLM
  API -- HTTPS read-only --> ERP
  API -- SMTP --> SMTP
```

Rules:
- Only the API connects to MongoDB. The document service has no database credentials.
- Suppliers reach only the edge proxy. The edge exposes the web app and `/api`, nothing else.
- Nothing leaves the client network. No public cloud, no hosted AI.

## 3. Components and why

| Component | Choice | Reason |
|---|---|---|
| API | Node 20, Express, TypeScript, Mongoose, zod | Fixed by the brief. One typed codebase for rules, auth and audit. |
| Database | MongoDB as a replica set | Fixed. Replica set gives multi-document transactions and failover. |
| Deadlines and approvals | Own state machine plus scheduler in the API | Few states, one process, easy to test with a simulated clock. A workflow engine (Temporal, Camunda) adds a service and a learning cost for about 10 rules. Revisit if flows multiply. |
| Background jobs | `jobs` collection in Mongo, claimed atomically | No extra service. Survives restarts. 50k documents a year is a trickle for Mongo. |
| Document service | Python, FastAPI, openpyxl, rapidfuzz | Excel is rule-based, so no model is needed. Python is best for scans and OCR. |
| AI for scans | OCR first (PaddleOCR), then a small vision-language model (Qwen2.5-VL 7B) served by vLLM *(assumption)* | Self-hosted, fits one 24 GB GPU. Output is always a suggestion the buyer confirms. |
| File storage | Local volume in Part C, MinIO in production | MinIO speaks S3, runs on-prem, and supports versioning and replication. |
| Virus scan | ClamAV | Free, on-prem. Files stay `quarantined` until clean. |
| Front end | React, TypeScript, TanStack Query, Router and Table, react-i18next | Server-state caching, virtualised grids, three languages from one build. |
| 3D | three.js via React Three Fiber, glTF with Meshopt and KTX2 | Fixed by the brief. Optimised at upload for 80 MB CAD files. |
| Staff login | OIDC against the client directory | Fixed by the brief. |
| Supplier login | Local accounts, argon2id, TOTP | Suppliers are outside the directory. |
| Monitoring | Prometheus, Grafana, Loki | Open source, on-prem. |

## 4. Main flows

### 4.1 End-to-end: RFQ to award
```mermaid
sequenceDiagram
  actor B as Buyer
  actor M as Manager
  actor S as Supplier
  participant API
  participant DB as MongoDB
  participant F as File store
  participant D as Doc service
  B->>API: create RFQ from part (PLM data cached)
  API->>DB: rfqs(draft) + audit
  B->>API: add 5 suppliers
  API->>API: check each is Approved or Active
  API->>DB: rfq.bidList + audit
  M->>API: approve bid list
  API->>DB: rfq status approved + approvals + audit
  B->>API: send RFQ
  API->>DB: rfq open, invitations, jobs(email) + audit
  S->>API: upload cost workbook
  API->>F: store file (quarantined)
  API->>DB: documents + jobs(extract)
  API->>D: POST /extract (job id, file key)
  D->>F: read workbook
  D->>API: callback with fields and 2 flags
  API->>DB: extractions saved, quote version 1 saved + audit
  B->>API: correct the 2 flags
  API->>DB: extraction.corrections (originals kept) + audit
  B->>API: compare 5 quotes, recommend winner
  API->>DB: award(pending) + audit
  M->>API: approve award
  API->>DB: TRANSACTION: award approved, supplier Active, audit
```

Records written: rfq, bid list, approvals, invitations, documents, jobs, extractions, quotes, quote versions, award, supplier state, audit entries (one per step).

### 4.2 Failure: document service down 30 minutes before a deadline
- Suppliers: upload succeeds. They see "Received, processing queued." The quote is not blocked, because a quote version is created from the upload at once and marked "extraction pending."
- Deadline: closes on time. The deadline depends on upload receipt time, not on extraction.
- Jobs: stay `queued`. The dispatcher retries with backoff (30 s, 1 min, 2 min, up to 5 min).
- Buyer: sees "extraction pending" for those quotes, and can open the raw workbook.
- Recovery: when the service returns, the queue drains with bounded concurrency. Statuses update live. Buyer is notified when each quote is ready. Nothing is lost, because the file and the job are saved before the service is called.
- Alert: queue age above 10 minutes pages the operator.

## 5. Non-functional targets

| Topic | Target |
|---|---|
| Availability | 99.5% in business hours *(assumption)* |
| Peak | 40 uploads in 30 minutes accepted with API p95 under 1 s |
| Extraction | Under 60 s per Excel file; scans queued |
| RPO / RTO | 15 minutes / 4 hours *(assumption)* |
| 3D | Optimised model of 8 MB or less, 300k triangles or fewer, first view in 5 s on 10 Mbps |
| Isolation | Zero cross-supplier reads, proven by automated tests on every build |

## 6. Assumptions
- Blocked suppliers can be unblocked by a manager back to the state they had before.
- Buyer review of a registration item is 5 working days, using a holiday calendar kept by the client.
- PLM and ERP expose read-only HTTP APIs. If not, a nightly export file is used.
- The client provides the SMTP relay, directory and GPU hardware.
