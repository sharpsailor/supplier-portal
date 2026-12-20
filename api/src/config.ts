// One switch for everything insecure-but-convenient: dev secrets, demo seed data, dev clock.
export const demo = process.env.DEMO_MODE === "true";
const DEFAULTS = ["dev-secret-change-me", "dev-service-token"];
function secret(name: string, fallback: string) {
  const v = process.env[name] || (demo ? fallback : undefined);
  if (!demo && (!v || v.length < 16 || DEFAULTS.includes(v))) throw new Error(`${name} must be set to a non-default value of at least 16 characters (or set DEMO_MODE=true)`);
  return v as string;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  mongoUrl: process.env.MONGO_URL ?? "mongodb://localhost:27017/portal?replicaSet=rs0",
  jwtSecret: secret("JWT_SECRET", "dev-secret-change-me"),
  serviceToken: secret("SERVICE_TOKEN", "dev-service-token"),
  filesDir: process.env.FILES_DIR ?? "/data/files",
  // Dev clock route: needs ENABLE_DEV_CLOCK=true and DEMO_MODE=true. Read per call so tests can toggle it.
  get devClock() { return process.env.ENABLE_DEV_CLOCK === "true" && process.env.DEMO_MODE === "true"; },
  // Real-time (not simulated) durations. Mutable so tests can override.
  jobs: { maxAttempts: 5, backoffBaseMs: 10_000, lockMs: 60_000, tickMs: 5_000 },
};
