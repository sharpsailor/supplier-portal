import { defineConfig } from "vitest/config";
// Existing tests run in demo mode (dev secrets, dev clock). config.test.ts toggles it per case.
export default defineConfig({ test: { env: { DEMO_MODE: "true", FILES_DIR: "/tmp/sp-test-files" } } });
