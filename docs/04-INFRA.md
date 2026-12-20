# Infrastructure and Operations

## 1. Part C (local): one `docker compose up`

| Service | Image | Notes |
|---|---|---|
| `mongo` | mongo:7, started with `--replSet rs0` | an init step runs `rs.initiate()`. Needed so transactions work. Healthcheck: `db.hello().isWritablePrimary`. |
| `api` | built from `api/` | depends on mongo healthy. Runs the seed (idempotent) then the server. Also runs the scheduler. |
| `docs` | built from `docs-service/` | no Mongo access. Mounts the shared `files` volume. |
| `web` | nginx with the built React app | proxies `/api` to the API. |
| volumes | `mongo-data`, `files` | |

Makefile: `make up`, `down`, `seed`, `test`, `e2e`, `logs`, `reset`.
`.env.example` holds all settings (JWT secret, service token, ports). No secret has a default: the API refuses to start unless `JWT_SECRET` and `SERVICE_TOKEN` are set (16+ chars; generate with `openssl rand -hex 32`) or `DEMO_MODE=true`. The Makefile sets `DEMO_MODE=true` for demo and e2e only; the image runs with `NODE_ENV=production`. Start order uses `depends_on: condition: service_healthy`.

## 2. Production on the client's servers

### Network zones
| Zone | Contains | Allowed in | Allowed out |
|---|---|---|---|
| Edge (DMZ) | reverse proxy + WAF | internet 443 | application zone 443 only |
| Application | web, API, document service, ClamAV | edge 443 | data zone, AI zone, PLM, ERP, SMTP, directory |
| Data | MongoDB replica set, MinIO | application zone only | backup target |
| AI | model server (GPU) | document service only | none |

Staff reach the application zone over the corporate network. Suppliers never see anything except the edge.

### Orchestration
k3s (Kubernetes) on the client's servers, because it gives rolling updates, health checks and restarts with little overhead. If the client has no Kubernetes skills, Docker Swarm or plain compose with systemd works for this size. Choice is documented, not assumed.

### Environments
Dev (compose on laptops), Test/UAT (a small k3s copy with anonymised data), Production. Same images in all three, different config.

### Security basics
TLS 1.3 at the edge, mTLS or service tokens inside. Secrets in Kubernetes secrets or Vault. Bank details encrypted per field with a key held outside the database. Disk encryption on the data servers. File scanning before a file is released. Rate limits and login lockout at the edge and API. Security headers and a strict CSP.

## 3. Backups and recovery
| Item | Method | RPO | RTO |
|---|---|---|---|
| MongoDB | replica set (3 nodes), daily snapshot, oplog archive every 15 min | 15 min | 4 h |
| Files | MinIO versioning and replication to a second site or tape | 1 h | 4 h |
| Config and secrets | in Git and vault backups | n/a | 1 h |
Restore is tested every quarter on UAT. A backup that has not been restored is not counted as a backup.

## 4. Monitoring
- Metrics (Prometheus): request rate, error rate, latency, job queue depth and age, extraction time, Mongo replication lag, disk, GPU use.
- Logs (Loki): JSON, with request ID and user ID. No document content or bank data in logs.
- Alerts: queue age over 10 min, error rate above 2%, replication lag over 30 s, disk over 80%, audit verify failed, certificate expiry within 14 days.
- Dashboards: API health, document pipeline, deadlines coming in the next 24 h.

## 5. Releasing with limited network access
1. CI builds and signs images, runs `make test` and `make e2e`.
2. Images and a release manifest are exported as a tarball with checksums.
3. The tarball is carried to the client (secure transfer or media) and loaded into the internal registry.
4. Deploy to UAT, run smoke tests, then to production with a rolling update.
5. Database changes are forward-only migrations, backward compatible for one release, so a rollback to the previous image works.
6. Rollback: redeploy the previous tag.

## 6. First-year sizing (assumptions below)

| Role | Count | Each | Why |
|---|---|---|---|
| API + web | 2 | 4 vCPU, 8 GB | stateless, 2 for availability. 2,200 users, a few hundred active at peak. |
| MongoDB | 3 | 8 vCPU, 32 GB, 1 TB NVMe | replica set. Working set small, metadata only. |
| Document service | 2 | 8 vCPU, 16 GB | CPU workbook parsing, OCR. |
| Model server | 1 | 1 GPU with 24 GB (for example L4 or A10), 8 vCPU, 32 GB | 7B vision-language model, scans only. |
| File store (MinIO) | 4 nodes or one NAS | 8 TB usable | see below |
| Edge proxy | 2 | 2 vCPU, 4 GB | |
| Monitoring + CI | 1 | 8 vCPU, 16 GB, 1 TB | |

Assumptions:
- Documents: 50,000 a year at 1 to 30 MB. Average 10 MB gives 0.5 TB, worst case 1.5 TB. Plus 3D models (about 2,000 parts at 80 MB raw plus optimised copies) near 0.3 TB. Plan 3 TB used in year one, 8 TB usable with versioning and growth.
- Peak: 40 suppliers upload in 30 minutes. Excel extraction takes about 5 s of CPU each, so two nodes clear it in minutes. Scans take about 30 s on GPU, so 40 scans clear in under 10 minutes.
- Mongo data: under 50 GB in year one, mostly audit and extraction records.
- If the GPU arrives six weeks late: Excel flow is unaffected (no model). Scans queue and are shown as "manual entry needed" until the GPU is live.
