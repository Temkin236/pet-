import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['test/**/*.test.js'], testTimeout: 15_000, hookTimeout: 20_000 } });
