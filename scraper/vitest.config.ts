import { defineConfig } from "vitest/config";

// The fixtures' dates are Amsterdam times, and moment writes dates with the
// local offset. Pinned so the tests pass the same on the Pi and on CI (UTC).
process.env.TZ = "Europe/Amsterdam";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/tests/**/*.test.ts"],
  },
});
