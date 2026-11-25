/**
 * Prebuild the LiveKit worker to one plain-JS ESM file (dist-agent/worker.mjs).
 * Job processes then start with plain `node` instead of compiling TypeScript through tsx,
 * which took >30s per process on a laptop on battery. npm packages stay external
 * (native modules such as @livekit/rtc-node load from node_modules as usual).
 * esbuild already ships with tsx/vite, so this adds no dependency.
 */
import { build } from 'esbuild'

const started = Date.now()
await build({
  entryPoints: ['server/livekit/worker.ts'],
  outfile: 'dist-agent/worker.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  sourcemap: 'linked',
  logLevel: 'warning',
})
console.log(`agent:build -> dist-agent/worker.mjs (${Date.now() - started} ms)`)
