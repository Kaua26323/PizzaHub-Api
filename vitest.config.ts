import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const srcDirectory = fileURLToPath(new URL('./src', import.meta.url));
const testsDirectory = fileURLToPath(new URL('./tests', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': srcDirectory,
      '@tests': testsDirectory,
    },
  },

  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'html', 'json', 'json-summary'],
      reportsDirectory: './coverage',
      thresholds: {
        lines: 94,
        statements: 94,
        functions: 98,
        branches: 92,
      },
    },

    projects: [
      {
        extends: true,
        test: {
          name: 'smoke',
          sequence: { groupOrder: 0 },
          environment: 'node',
          include: ['tests/smoke/**/*.test.ts'],
        },
      },

      {
        extends: true,
        test: {
          name: 'unit',
          sequence: { groupOrder: 1 },
          environment: 'node',
          include: ['tests/unit/**/*.spec.ts'],
        },
      },

      {
        extends: true,
        test: {
          name: 'integration',
          sequence: { groupOrder: 3 },
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          setupFiles: ['tests/setup/integration.ts'],
          fileParallelism: false,
        },
      },

      {
        extends: true,
        test: {
          name: 'http',
          sequence: { groupOrder: 2 },
          environment: 'node',
          include: ['tests/http/**/*.test.ts'],
          setupFiles: ['tests/setup/http.ts'],
          fileParallelism: false,
        },
      },
    ],
  },
});
