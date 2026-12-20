import request from "supertest";
import { Types } from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { Part, Quote, QuoteVersion } from "../src/models.js";
import { auth, invite, mkRfq, mkSupplier, setup, teardown } from "./helpers.js";

beforeAll(setup); afterAll(teardown);
let A: any, B: any, C: any, R: Record<string, any>, hA: any;
beforeAll(async () => {
  A = await mkSupplier("active"); B = await mkSupplier("active"); C = await mkSupplier("approved");
  R = {
    ab: await mkRfq({ status: "open", bidList: invite(A, B) }),
    b: await mkRfq({ status: "open", bidList: invite(B) }),
    a: await mkRfq({ status: "closed", bidList: invite(A) }),
    draftA: await mkRfq({ status: "draft", bidList: invite(A) }),
    c: await mkRfq({ status: "open", bidList: invite(C) }),
  };
  hA = auth("supplier", String(A._id));
  for (const [sup, price] of [[B, 77], [A, 11]] as const) {
    const q = await Quote.create({ rfqId: R.ab._id, supplierId: sup._id, currentVersion: 1, status: "submitted" });
    await QuoteVersion.create({ quoteId: q._id, rfqId: R.ab._id, supplierId: sup._id, version: 1, round: 1, currency: "EUR", lines: [{ lineId: "L", unitPrice: price }], submittedBy: "t" });
  }
  await Quote.create({ rfqId: R.b._id, supplierId: B._id, currentVersion: 1, status: "submitted" });
});
const get = (p: string, h = hA) => request(app).get(`/api${p}`).set(h);
const ids = (body: any[]) => body.map((x) => x.id).sort();
const want = () => [R.ab, R.a].map((r) => String(r._id)).sort();

describe("isolation", () => {
  it("IS8 list returns only A's rows (invisible draft excluded)", async () => {
    const r = await get("/me/invitations");
    expect(r.status).toBe(200); expect(ids(r.body)).toEqual(want());
  });
  it("IS1/IS10 other supplier's or non-invited RFQ is 404; own is 200", async () => {
    expect((await get(`/me/invitations/${R.b._id}`)).status).toBe(404);
    expect((await get(`/me/invitations/${R.c._id}`)).status).toBe(404);
    expect((await get(`/me/invitations/${R.draftA._id}`)).status).toBe(404);
    expect((await get(`/me/invitations/${R.ab._id}`)).status).toBe(200);
  });
  it("IS5 supplierId of B in query or body is ignored", async () => {
    const q = await get(`/me/invitations?supplierId=${B._id}`);
    expect(ids(q.body)).toEqual(want());
    const b = await request(app).get("/api/me/invitations").query({ supplierId: String(B._id) }).set(hA).send({ supplierId: String(B._id) });
    expect(ids(b.body)).toEqual(want());
    expect((await get(`/me/invitations/${R.b._id}?supplierId=${B._id}`)).status).toBe(404);
  });
  it("IS6 supplier is 403 on staff routes", async () => {
    for (const [m, p] of [["get", "/audit"], ["get", "/suppliers"], ["get", "/parts"], ["post", `/rfqs/${R.ab._id}/bidlist`],
      ["post", `/rfqs/${R.ab._id}/approve-bidlist`], ["post", `/rfqs/${R.ab._id}/send`], ["post", `/suppliers/${A._id}/transition`]] as const)
      expect((await (request(app) as any)[m](`/api${p}`).set(hA).send({ to: "blocked" })).status, `${m} ${p}`).toBe(403);
  });
  it("no token is 401", async () => {
    expect((await request(app).get("/api/me/invitations")).status).toBe(401);
  });
  it("IS7 guessed IDs are always 404 in the same time class", async () => {
    const t = async (id: string) => { const s = performance.now(); const r = await get(`/me/invitations/${id}`); return [r.status, performance.now() - s] as const; };
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1];
    const other: number[] = [], rnd: number[] = [];
    for (let i = 0; i < 25; i++) {
      const [s1, t1] = await t(String(R.b._id)); const [s2, t2] = await t(String(new Types.ObjectId()));
      const [s3] = await t("1"); const [s4] = await t(`00000000000000000000000${i % 10}`);
      expect([s1, s2, s3, s4]).toEqual([404, 404, 404, 404]); other.push(t1); rnd.push(t2);
    }
    expect(Math.abs(med(other) - med(rnd))).toBeLessThan(25);
  });
  it("IS2 A cannot read B's quote or versions (404); on a shared RFQ A sees only its own", async () => {
    expect((await get(`/me/quotes/${R.b._id}`)).status).toBe(404);
    expect((await get(`/me/quotes/${R.b._id}/versions`)).status).toBe(404);
    expect((await get(`/me/quotes/${R.b._id}/versions?supplierId=${B._id}`)).status).toBe(404);
    expect((await get(`/me/quotes/${R.c._id}/versions`)).status).toBe(404);
    const v = await get(`/me/quotes/${R.ab._id}/versions`);
    expect(v.status).toBe(200); expect(v.body).toHaveLength(1); expect(v.body[0].lines[0].unitPrice).toBe(11);
    expect(JSON.stringify(v.body)).not.toContain(String(B._id));
    expect((await get(`/me/quotes/${R.ab._id}`)).body).toMatchObject({ currentVersion: 1, status: "submitted" });
  });
  it("invitation parts carry number and name, list and detail", async () => {
    const mine = R.ab.parts[0], part = await Part.findById(mine.partId).lean();
    const want = { partId: String(mine.partId), number: part!.number, name: part!.name, qty: mine.qty };
    const d = await get(`/me/invitations/${R.ab._id}`);
    expect(d.body.parts[0]).toEqual(want);
    expect((await get("/me/invitations")).body.find((x: any) => x.id === String(R.ab._id)).parts[0]).toEqual(want);
    expect((await get("/audit")).status).toBe(403);
  });
  it("IS11 no other supplier's name or id appears in any response", async () => {
    const text = JSON.stringify([(await get("/me/invitations")).body, (await get(`/me/invitations/${R.ab._id}`)).body]);
    for (const x of [B, C]) { expect(text).not.toContain(x.name); expect(text).not.toContain(String(x._id)); }
    expect(text).not.toMatch(/price/i);
  });
});
