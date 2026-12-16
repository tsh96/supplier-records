import { applyD1Migrations, env } from 'cloudflare:test'

// Setup files run as ES modules before each test file, so waiting here is supported.
// eslint-disable-next-line antfu/no-top-level-await
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
