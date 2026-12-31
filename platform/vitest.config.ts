import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    // Default to node — most of our tests are pure-logic / SQL / API handler.
    // Tests that need browser APIs can override per-file with `// @vitest-environment jsdom`.
    environment: 'node',
    globals: true,
    include: [
      // src/__tests__/** is a legacy hand-rolled test runner with its own
      // `test-helpers.ts` providing describe()/test()/runAll() shims —
      // intentionally NOT vitest-compatible. The files print pass/fail to
      // stdout and exit non-zero on failure; run them standalone with
      // `npx tsx src/__tests__/<file>.test.ts` if needed. vitest skips
      // them so CI reports the right pass/fail counts.
      // (rules-pricing assertions about live code drift — rules page
      //  copy, $130 references, pricing — should be migrated to vitest
      //  cases under tests/unit/ over time.)
      'tests/unit/**/*.test.ts',
      'tests/smoke/**/*.test.ts',
      // Opt-in tests needing a REAL database. Collected so they are visibly
      // SKIPPED rather than silently uncollected — an uncollected test file is
      // indistinguishable from one that does not exist, which is how a test
      // meant to guard a money path can quietly stop guarding anything. Each
      // file gates itself on its own dedicated env var and refuses to run
      // against a production-shaped host.
      'tests/integration/**/*.test.ts',
    ],
    // Tests that hit the DB or external APIs should be skipped in CI by env var.
    // Mark them with `it.skipIf(process.env.SKIP_INTEGRATION === '1')`.
    setupFiles: ['./tests/setup.ts'],
    // CI runs tend to be flaky on socket-bound tests; bump default timeout.
    testTimeout: 10_000,
    pool: 'threads',
    poolOptions: {
      threads: {
        singleThread: false,
      },
    },
  },
  // Next compiles .tsx with React's automatic JSX runtime, so components do not
  // import React themselves. esbuild defaults to the classic runtime, which
  // makes any component rendered from a test throw "React is not defined".
  // Match Next so component-level tests can render real .tsx files.
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // `server-only` throws when imported outside a React Server Component.
      // Next aliases it away in webpack; the smoke suite cold-imports route
      // modules under plain node, so alias it to an empty stub here too.
      'server-only': path.resolve(__dirname, './tests/stubs/server-only.js'),
    },
  },
})
