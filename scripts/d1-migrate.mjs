// Applies D1 migrations to the database named in cloudflare.config.ts.
//   node scripts/d1-migrate.mjs --local   local development database
//   node scripts/d1-migrate.mjs           the deployed database
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'

const config = readFileSync(new URL('../cloudflare.config.ts', import.meta.url), 'utf8')
const id = /const D1_DATABASE_ID = '([^']+)'/.exec(config)?.[1]
if (!id) {
  console.error('D1_DATABASE_ID not found in cloudflare.config.ts')
  process.exit(1)
}
const args = process.argv.slice(2)
if (!args.includes('--local') && id.startsWith('00000000-')) {
  console.error('cloudflare.config.ts still has the placeholder database id. Run `pnpm cf d1 create --name supplier-records` and paste its id first.')
  process.exit(1)
}
const result = spawnSync('cf', [
  'd1',
  'migrations',
  'apply',
  id,
  ...args,
], { stdio: 'inherit', shell: process.platform === 'win32' })
process.exit(result.status ?? 1)
