import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './server/index.ts' with { type: 'cf-worker' }

const D1_DATABASE_ID = '6c4eb892-179b-4879-a455-ec9ec40a0693'

export default defineConfig({
  worker: {
    name: 'account-records',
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
        name: 'account-records',
        // Replace with the id printed by `cf d1 create` before the first deploy
        // (README, "Deploy"). The placeholder only names the local database.
        id: D1_DATABASE_ID,
      }),
      // The single sign-in token. Locally it comes from .dev.vars.
      AUTH_TOKEN: bindings.secret(),
      // The assistant's Claude API key (README, "Assistant"). Locally it comes from .dev.vars.
      ANTHROPIC_API_KEY: bindings.secret(),
      // The Claude model the assistant runs on.
      AGENT_MODEL: bindings.text('claude-sonnet-5-6'),
    },
  },
})
