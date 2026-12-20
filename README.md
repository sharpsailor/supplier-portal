# Supplier Portal

## Run
```
make up        # builds and starts mongo, api, docs, web (about 1 minute the first time)
```
Open http://localhost:8080. Other targets: `make down`, `make reset` (wipes data), `make seed`, `make test`, `make logs`.
`make e2e` runs the whole business flow against the live stack (42 checks). `make up` and `make e2e` run in demo mode (the Makefile exports `DEMO_MODE=true`). A plain `docker compose up` needs `JWT_SECRET` and `SERVICE_TOKEN` set (16+ characters, not the defaults) or `DEMO_MODE=true`; otherwise the API refuses to start, by design.

## Seeded users (demo mode only, password `demo1234`)

Demo users exist only when `DEMO_MODE=true` (set by `make up`). Without it the API refuses to start unless `JWT_SECRET` and `SERVICE_TOKEN` are set to non-default values of 16+ characters, and no users are seeded. To create the first manager outside demo mode set `BOOTSTRAP_MANAGER_EMAIL` and `BOOTSTRAP_MANAGER_PASSWORD`; it is created once, only if no staff user exists.

| Email | Role | Supplier state |
|---|---|---|
| buyer@demo.test | buyer | |
| manager@demo.test | manager | |
| alpha@demo.test | supplier | candidate |
| bravo@demo.test | supplier | approved |
| charlie@demo.test | supplier | active |
| delta@demo.test | supplier | blocked (was approved) |

Seed also adds part `P-1001` with a 3D model: Cesium Milk Truck, (c) 2017 Cesium, CC BY 4.0, from the Khronos glTF-Sample-Assets repo. The seed is safe to run again.

## Layout
`api/` Express + TypeScript + Mongoose (only service that talks to MongoDB) · `docs-service/` FastAPI, no DB access · `web/` React + Vite, served by nginx · `docs/` design docs.

## Status
Done: compose stack, MongoDB replica set, login with roles, seed, health checks.
Not yet: state machine, RFQ flow, isolation tests, scheduler, audit log, extraction, viewer, e2e script.

CI note: `.github/workflows/ci.yml` uses `actions/checkout`; the self-hosted runner must mirror that action internally (no external access on-prem).

## Dashboard (web/)

"Dashboard" is read as per-role home screens: suppliers see their invitations and quotes, buyers the RFQ list and RFQ pages, managers the approval queue, supplier states and audit log. No new dependencies; the client shows server flags and server error codes as returned. The send path is 3 clicks from the RFQ list (open RFQ, Send, Confirm), by design; this is not machine-verified. UI1-UI3 (staff-only routes) are machine-verified at the API; only the screens that use them are a manual check.

`GET /rfqs` returns at most 200 RFQs, oldest deadline first.

## Known limits
- Supplier screens show the last 6 characters of a part id, not its number.
- The manager approval queue makes one detail call per pending RFQ.
- Compare totals sum only the lines a supplier quoted, so a partial quote can look cheaper.
- No automated UI tests; the UI has had a limited manual pass only.
- Not built: extraction, 3D viewer, files, comments, real-time, `/audit/verify`.
