/**
 * Makes a user an admin, or takes admin away.
 *
 *   npm run admin:grant -- <username or email>
 *   npm run admin:revoke -- <username or email>
 *
 * Uses DATABASE_URL from .env, so with the Supabase URLs it changes the live
 * site. Takes effect at once: admin requests read the role from the database.
 */
const { prisma } = require('../src/db/prisma');

async function main() {
  const revoke = process.argv.includes('--revoke');
  const who = process.argv.slice(2).find((a) => !a.startsWith('--'))?.trim().toLowerCase();
  if (!who) {
    console.error('Usage: npm run admin:grant -- <username or email>   (or admin:revoke)');
    process.exitCode = 1;
    return;
  }
  const user = await prisma.user.findFirst({
    where: { OR: [{ username: who }, { email: who }] },
    select: { id: true, username: true, role: true },
  });
  if (!user) {
    console.error(`No user with the username or email "${who}".`);
    process.exitCode = 1;
    return;
  }
  const role = revoke ? 'USER' : 'ADMIN';
  if (user.role === role) {
    console.log(`${user.username} is already ${role === 'ADMIN' ? 'an admin' : 'not an admin'}.`);
    return;
  }
  await prisma.user.update({ where: { id: user.id }, data: { role } });
  console.log(revoke ? `${user.username} is no longer an admin.` : `${user.username} is now an admin. They see Admin in the menu after logging in again or reloading.`);
}

main()
  .catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
