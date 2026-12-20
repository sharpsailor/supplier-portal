export const config = {
  port: Number(process.env.PORT ?? 3000),
  mongoUrl: process.env.MONGO_URL ?? "mongodb://localhost:27017/portal?replicaSet=rs0",
  jwtSecret: process.env.JWT_SECRET ?? "dev-secret-change-me",
  seedPassword: process.env.SEED_PASSWORD ?? "demo1234",
  filesDir: process.env.FILES_DIR ?? "/data/files",
  // Dev clock route: needs ENABLE_DEV_CLOCK=true and NODE_ENV!=production. Read per call so tests can toggle it.
  get devClock() { return process.env.ENABLE_DEV_CLOCK === "true" && process.env.NODE_ENV !== "production"; },
  // Real-time (not simulated) durations. Mutable so tests can override.
  jobs: { maxAttempts: 5, backoffBaseMs: 10_000, lockMs: 60_000, tickMs: 5_000 },
};
if (process.env.NODE_ENV === "production" && config.jwtSecret === "dev-secret-change-me") {
  throw new Error("JWT_SECRET must be set in production");
}
