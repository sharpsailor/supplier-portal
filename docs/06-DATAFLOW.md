# Data Flow Diagrams

## 1. Information flow: who sends what, where it lands

```mermaid
flowchart TB
  S([Supplier]) -->|"registration steps, quote workbook, comments"| API
  B([Buyer]) -->|"RFQ, bid list, corrections, award recommendation"| API
  M([Manager]) -->|"approvals, supplier state, unblock"| API
  PLM[(PLM)] -->|"part data + 3D model, read-only"| API
  ERP[(ERP)] -->|"supplier + purchase data, read-only"| API

  API{{"API<br/>checks role, isolation, rules<br/>(only MongoDB client)"}}

  API -->|"every change, same transaction"| AUD[(audit_log<br/>hash chain)]
  API -->|"entities"| DB[(MongoDB<br/>suppliers, rfqs, quotes,<br/>quote_versions, awards, comments)]
  API -->|"files"| FS[(File store)]
  API -->|"scan"| AV[ClamAV]
  API -->|"extract job"| DOC[Document service]
  FS -->|"read workbook"| DOC
  DOC -->|"model call (scans only)"| AI[Model server on GPU]
  DOC -->|"fields + flags + confidence"| API
  API -->|"emails, reminders"| MAIL[Mail relay]
  API -->|"live status"| S
  API -->|"live status, flagged fields"| B
```

## 2. Database flow: what is written, in order, end to end

```mermaid
flowchart LR
  subgraph SG1["1. Supplier registration"]
    direction TB
    R1[supplier fills 7 steps] --> W1[("registrations<br/>suppliers (candidate)")]
    W1 --> R2[buyer marks items OK / Not OK] --> W2[("registrations.items")]
    R2 --> R3[manager approves] --> W3[("suppliers.state = approved<br/>sites[].supplierCode")]
  end
  subgraph SG2["2. RFQ build and approval"]
    direction TB
    Q1[buyer creates RFQ from part] --> W4[("rfqs (draft)<br/>parts cached from PLM")]
    W4 --> Q2[add suppliers: check state] --> W5[("rfqs.bidList")]
    W5 --> Q3[manager approves list: re-check] --> W6[("rfqs.status = bid_approved<br/>approvals")]
    W6 --> Q4[buyer sends: re-check] --> W7[("rfqs.status = open<br/>jobs: emails, reminder, close")]
  end
  subgraph SG3["3. Supplier response"]
    direction TB
    U1[upload workbook] --> W8[("file store (quarantined)<br/>documents")]
    W8 --> U2[scan clean] --> W9[("documents.scan = clean<br/>quote_versions v1 (pending)<br/>quotes.currentVersion<br/>jobs: extract")]
    W9 --> U3[doc service result] --> W10[("extractions.fields + flags")]
    W10 --> U4[buyer corrects] --> W11[("extractions.fields.correction<br/>(original kept)<br/>quote_versions.lines confirmed")]
    U4 --> U5[supplier revises] --> W12[("quote_versions v2 (v1 unchanged)")]
  end
  subgraph SG4["4. Deadline"]
    direction TB
    D1[24 h before] --> W13[("jobs claimed<br/>bidList.reminderSentAt")]
    D1 --> D2[deadline reached] --> W14[("rfqs.status = closed<br/>quotes locked")]
  end
  subgraph SG5["5. Award"]
    direction TB
    A1[buyer recommends] --> W15[("awards (pending)<br/>rfqs.status = awarding")]
    W15 --> A2[manager approves] --> W16[("TRANSACTION:<br/>awards approved<br/>suppliers.state = active<br/>rfqs.status = awarded")]
  end
  SG1 --> SG2 --> SG3 --> SG4 --> SG5
```

Every step that changes a state, an approval or a quote also writes one `audit_log` entry in the same transaction (see section 5).

## 3. Upload to confirmed quote (the most complex path)

```mermaid
sequenceDiagram
  actor S as Supplier
  participant API
  participant F as File store
  participant DB as MongoDB
  participant D as Doc service
  actor B as Buyer
  S->>API: POST upload (workbook)
  API->>F: save (random key, quarantined)
  API->>DB: documents (quarantined)
  API->>API: ClamAV scan
  API->>DB: TX: documents clean, quote_versions (pending), quotes pointer, jobs(extract), audit
  API-->>S: 202 + status link
  API->>D: POST /extract (jobId, fileKey)
  D->>F: read workbook
  D->>D: find header, map columns, parse, validate
  D->>API: callback (fields, flags, confidence)
  API->>DB: TX: extractions saved, job done, audit
  API-->>S: status: processed
  API-->>B: live update: flagged fields
  B->>API: PATCH field with corrected value
  API->>DB: TX: correction stored beside original, quote_versions lines confirmed, audit
```

## 4. Collections and how they link

```mermaid
erDiagram
  SUPPLIERS ||--o{ USERS : "has"
  SUPPLIERS ||--o{ REGISTRATIONS : "completes"
  SUPPLIERS ||--o{ DOCUMENTS : "owns"
  SUPPLIERS ||--o{ QUOTES : "submits"
  SUPPLIERS ||--o{ COMMENTS : "thread owner"
  RFQS }o--o{ PARTS : "includes"
  RFQS ||--o{ QUOTES : "receives"
  RFQS ||--o| AWARDS : "ends in"
  RFQS ||--o{ COMMENTS : "discussed in"
  PARTS ||--o{ COMMENTS : "pinned on"
  QUOTES ||--o{ QUOTE_VERSIONS : "keeps every version"
  DOCUMENTS ||--o| EXTRACTIONS : "produces"
  QUOTE_VERSIONS ||--o| EXTRACTIONS : "checked by"
  AWARDS }o--o{ SUPPLIERS : "shares to"
  SUPPLIERS { string state "candidate, approved, active, blocked" }
  RFQS { string status "draft to awarded" }
  AUDIT_LOG { int seq "hash chained" }
  JOBS { string status "queued, running, done, failed" }
```
`audit_log` and `jobs` link to everything by `entity.type` and `entity.id`, so they are not drawn as lines.

## 5. How the audit chain works

```mermaid
flowchart LR
  E1["entry 1<br/>seq 1<br/>prevHash 0<br/>hash h1"] --> E2["entry 2<br/>seq 2<br/>prevHash h1<br/>hash h2"] --> E3["entry 3<br/>seq 3<br/>prevHash h2<br/>hash h3"] --> HEAD[("audit_head<br/>seq 3, h3")]
  HEAD -.nightly copy.-> OUT["head hash kept outside the database"]
```
Change any past entry and every later hash stops matching. `GET /audit/verify` points at the first broken `seq`.
