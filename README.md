# Supplier Portal

## Run
```
make up        # builds and starts mongo, api, docs, web (about 1 minute the first time)
```
Open http://localhost:8080. Other targets: `make down`, `make reset` (wipes data), `make seed`, `make test`, `make logs`.
`make e2e` is not written yet.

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

"Dashboard" is read as per-role home screens: suppliers see their invitations and quotes, buyers the RFQ list and RFQ pages, managers the approval queue, supplier states and audit log. No new dependencies; the client shows server flags and server error codes as returned. The click path from the RFQ list to a sent RFQ is 4 by design (open RFQ, Send, Confirm, plus the list itself); this is not machine-verified, and UI1-UI3 are manual checks.
