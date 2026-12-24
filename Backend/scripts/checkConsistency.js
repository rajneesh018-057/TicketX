/**
 * Checks the data's consistency and prints what it finds (see src/services/consistencyService.js).
 *
 *   npm run check:consistency              report only: changes nothing
 *   npm run check:consistency -- --fix     also repair seats and stale seat locks
 *
 * Uses the same .env as the server, so it checks the server's database and Redis.
 * Safe to run while the server is running. Exits with 1 if anything needs a person.
 */
const { prisma } = require('../src/db/prisma');
const { connectRedis, closeRedis } = require('../src/redis/client');
const { checkConsistency } = require('../src/services/consistencyService');

const repair = process.argv.includes('--fix');

async function main() {
  await connectRedis();
  const report = await checkConsistency({ repair });
  console.log(`Consistency check, ${report.checkedAt.toISOString()}${repair ? ' (repairing)' : ' (report only, --fix to repair)'}\n`);
  for (const f of report.findings) {
    const status = f.skipped ? `skipped: ${f.skipped}` : !f.count ? 'ok' : f.action === 'repaired' ? (repair ? `${f.count} found, ${f.repaired} repaired` : `${f.count} found, repairable with --fix`) : `${f.count} found, NEEDS A PERSON`;
    console.log(`  ${f.kind.padEnd(32)} ${status}`);
    for (const line of f.sample) console.log(`      ${line}`);
  }
  console.log(report.needsPerson ? `\n${report.needsPerson} problem(s) need a person.` : '\nNothing needs a person.');
  process.exitCode = report.needsPerson ? 1 : 0;
}

main()
  .catch((err) => {
    console.error(`\nError: ${err.message}`);
    process.exitCode = 2;
  })
  .finally(() => Promise.allSettled([prisma.$disconnect(), closeRedis()]));
