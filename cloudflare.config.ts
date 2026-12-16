import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './server/index.ts' with { type: 'cf-worker' }

const D1_DATABASE_ID = '00000000-0000-4000-8000-000000000000'

export default defineConfig({
  worker: {
    name: 'supplier-records',
    compatibilityDate: '2026-12-08',
    entrypoint,
    assets: {
      // The Vue router owns every non-API path; /api/* always reaches the Worker.
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    observability: { enabled: true },
    env: {
      DB: bindings.d1({
        name: 'supplier-records',
        // Replace with the id printed by `cf d1 create` before the first deploy
        // (README, "Deploy"). The placeholder only names the local database.
        id: D1_DATABASE_ID,
      }),
      // The single sign-in token. Locally it comes from .dev.vars.
      AUTH_TOKEN: bindings.secret(),
    },
  },
})
