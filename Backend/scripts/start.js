/**
 * The container's start command: applies migrations first if RUN_MIGRATIONS
 * is "true", then starts the server in this same process (so it still gets
 * SIGTERM and shuts down cleanly).
 *
 * For hosts with no separate release step, such as Render's free plan. Prisma
 * takes a lock while migrating, so instances starting together are safe.
 * If a migration fails, the server does not start.
 */
const { execFileSync } = require('child_process');
const path = require('path');

if (process.env.RUN_MIGRATIONS === 'true') {
  console.log('[start] applying database migrations');
  const prismaCli = require.resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: path.join(__dirname, '..'),
    stdio: 'inherit',
  });
}

require('../server.js');
