import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { app } from "../src/app.js";
import { ISOLATION_ALLOWLIST } from "./isolationAllowlist.js";

const SRC = path.resolve(__dirname, "../src");
const files = fs.readdirSync(SRC).filter((f) => f.endsWith(".ts"));
const read = (f: string) => fs.readFileSync(path.join(SRC, f), "utf8");

describe("only stateMachine.ts writes supplier state", () => {
  const WRITE = /\.state\s*=(?!=)|\.previousState\s*=(?!=)|\$(?:set|setOnInsert|unset|rename|inc)\s*:\s*\{[^}]*\b(?:state|previousState)\b|Supplier\.(?:create|insertMany|bulkWrite|replaceOne|findOneAndReplace)|new Supplier\(/;
  // seed.ts only inserts demo rows on first start (setOnInsert); it never moves an existing supplier.
  for (const f of files.filter((f) => !["stateMachine.ts", "seed.ts"].includes(f)))
    it(f, () => expect(read(f)).not.toMatch(WRITE));
  it("generic supplier update is a zod whitelist", () => {
    expect(read("routes.ts")).toMatch(/Supplier\.updateOne\([^)]*\$set: patch/);
  });
});

describe("only rfqs.ts writes Rfq status", () => {
  const WRITE = /Rfq\.(?:updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|replaceOne|findOneAndReplace|bulkWrite|insertMany)\([^;]*\bstatus\b|(?:rfq|r)\.status\s*=(?!=)/;
  for (const f of files.filter((f) => !["rfqs.ts", "seed.ts"].includes(f)))
    it(f, () => expect(read(f)).not.toMatch(WRITE));
});

describe("time comes from now()", () => {
  for (const f of files.filter((f) => f !== "clock.ts"))
    it(f, () => expect(read(f)).not.toMatch(/Date\.now\(|new Date\(\)/));
});

describe("supplier routes use only the scoped repo", () => {
  it("supplierRoutes.ts does not import models", () => expect(read("supplierRoutes.ts")).not.toMatch(/models\.js/));
});

// Walk the express router tree. Staff-only routes carry requireRole() without "supplier".
function routes(stack: any[], prefix = ""): { key: string; staffOnly: boolean }[] {
  return stack.flatMap((l) => {
    if (l.route) {
      const handlers = l.route.stack.map((s: any) => s.handle);
      const staffOnly = handlers.some((h: any) => h.roles && !h.roles.includes("supplier"));
      return Object.keys(l.route.methods).map((m) => ({ key: `${m.toUpperCase()} ${prefix}${l.route.path}`, staffOnly }));
    }
    if (l.handle?.stack) {
      const p = l.regexp.source.replace("^", "").replace("\\/?(?=\\/|$)", "").replace(/\\\//g, "/");
      return routes(l.handle.stack, prefix + p);
    }
    return [];
  });
}
describe("route sweep", () => {
  const all = routes((app as any)._router.stack);
  it("finds routes", () => expect(all.length).toBeGreaterThan(8));
  it("every supplier-reachable route is on the isolation allowlist", () => {
    const missing = all.filter((r) => !r.staffOnly && !(r.key in ISOLATION_ALLOWLIST)).map((r) => r.key);
    expect(missing).toEqual([]);
  });
  it("allowlist has no stale entries", () => {
    const keys = new Set(all.map((r) => r.key));
    expect(Object.keys(ISOLATION_ALLOWLIST).filter((k) => !keys.has(k))).toEqual([]);
  });
});

describe("email is a sink", () => {
  it("api has no mail or smtp library", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(SRC, "../package.json"), "utf8"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => /mail|smtp|ses|sendgrid|postmark/i.test(d))).toEqual([]);
  });
  it("handlers.ts imports and does no I/O except the database", () => {
    const src = read("handlers.ts");
    expect([...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).filter((m) => !m.startsWith("./") && m !== "mongoose")).toEqual([]);
    expect(src).not.toMatch(/\bfetch\(|node:|require\(|process\.env/);
  });
});
