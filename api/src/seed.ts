import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { hash } from "./auth.js";
import { config } from "./config.js";
import { initAudit } from "./audit.js";
import { Part, Supplier, User } from "./models.js";

// Idempotent: safe to run on every start.
export async function seed() {
  await initAudit();
  // demo is read per call (not just at import) so tests can toggle it; config.ts fixed it at boot for the server.
  const isDemo = process.env.DEMO_MODE === "true";
  const email = process.env.BOOTSTRAP_MANAGER_EMAIL, bpw = process.env.BOOTSTRAP_MANAGER_PASSWORD;
  if (email && bpw && !(await User.exists({ role: { $in: ["buyer", "manager"] } }))) {
    await User.create({ email, name: "Bootstrap Manager", role: "manager", passwordHash: hash(bpw) });
    console.log("seed: bootstrap manager created");
  }
  if (!isDemo) { console.log("seed: no users seeded"); return; }
  const suppliers = [
    { name: "Alpha Castings Ltd", state: "candidate", country: "India", commodities: ["castings"] },
    { name: "Bravo Stampings Co", state: "approved", country: "Japan", code: "BRV-001", commodities: ["stampings"] },
    { name: "Charlie Plastics GmbH", state: "active", country: "Germany", code: "CHA-001", commodities: ["plastics"] },
    { name: "Delta Fasteners Inc", state: "blocked", previousState: "approved", country: "China", code: "DEL-001", commodities: ["fasteners"] },
  ] as const;

  const ids: Record<string, mongoose.Types.ObjectId> = {};
  for (const s of suppliers) {
    const doc = await Supplier.findOneAndUpdate(
      { name: s.name },
      { $setOnInsert: {
        state: s.state, previousState: "previousState" in s ? s.previousState : undefined,
        commodities: s.commodities,
        sites: [{ name: "Main site", country: s.country, supplierCode: "code" in s ? s.code : undefined }],
        contacts: [{ name: "Contact", email: `contact@${s.name.split(" ")[0].toLowerCase()}.test`, role: "Sales" }],
      } },
      { upsert: true, new: true });
    ids[s.name] = doc._id;
  }

  const pw = hash(process.env.SEED_PASSWORD || "demo1234");
  const users = [
    { email: "buyer@demo.test", name: "Bela Buyer", role: "buyer" },
    { email: "manager@demo.test", name: "Mira Manager", role: "manager" },
    { email: "alpha@demo.test", name: "Alpha User", role: "supplier", supplierId: ids["Alpha Castings Ltd"] },
    { email: "bravo@demo.test", name: "Bravo User", role: "supplier", supplierId: ids["Bravo Stampings Co"] },
    { email: "charlie@demo.test", name: "Charlie User", role: "supplier", supplierId: ids["Charlie Plastics GmbH"] },
    { email: "delta@demo.test", name: "Delta User", role: "supplier", supplierId: ids["Delta Fasteners Inc"] },
  ];
  for (const u of users) await User.updateOne({ email: u.email }, { $setOnInsert: { ...u, passwordHash: pw } }, { upsert: true });

  // One part with a 3D model. The model file is copied to the files volume.
  const modelRel = "models/P-1001.glb";
  const src = path.resolve("seed-assets/P-1001.glb");
  const dst = path.join(config.filesDir, modelRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  await Part.updateOne({ number: "P-1001" }, { $setOnInsert: {
    name: "Cargo truck body (demo part)", commodity: "stampings", modelFile: modelRel,
    modelSource: fs.existsSync(path.resolve("seed-assets/SOURCE.txt")) ? fs.readFileSync(path.resolve("seed-assets/SOURCE.txt"), "utf8").trim() : "see seed/models",
  } }, { upsert: true });

  console.log("seed ok: 2 staff users, 4 suppliers (+4 supplier users), 1 part");
}

// allow `node dist/seed.js` to run it on its own
if (process.argv[1]?.endsWith("seed.js")) {
  await mongoose.connect(config.mongoUrl);
  await seed();
  await mongoose.disconnect();
}
