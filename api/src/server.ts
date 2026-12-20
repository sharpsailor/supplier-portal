import mongoose from "mongoose";
import { app } from "./app.js";
import { config } from "./config.js";
import { loadClockOffset } from "./clockAdmin.js";
import { startScheduler } from "./scheduler.js";
import { seed } from "./seed.js";

await mongoose.connect(config.mongoUrl);
await seed();
await loadClockOffset();
startScheduler();
app.listen(config.port, () => console.log(`api listening on ${config.port}`));
