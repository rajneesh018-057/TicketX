const fs = require('fs');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('../../generated/prisma');
const config = require('../config');

function sslOptions() {
  if (config.databaseSsl === 'disable') return undefined;
  if (config.databaseCaCert) {
    return { ca: fs.readFileSync(config.databaseCaCert, 'utf8') };
  }
  // Supabase's certificate is signed by its own CA, which Node does not trust
  // by default. Set DATABASE_CA_CERT to verify it properly in production.
  return { rejectUnauthorized: false };
}

function stripSslParams(url) {
  // sslmode in the URL would override the ssl object above.
  const u = new URL(url);
  u.searchParams.delete('sslmode');
  u.searchParams.delete('pgbouncer');
  return u.toString();
}

const adapter = new PrismaPg({
  connectionString: stripSslParams(config.databaseUrl),
  ssl: sslOptions(),
  max: config.databasePoolSize,
});

const prisma = new PrismaClient({ adapter });

// Prisma's error code for a unique-constraint violation.
const isUniqueViolation = (err) => err?.code === 'P2002';

module.exports = { prisma, isUniqueViolation };
