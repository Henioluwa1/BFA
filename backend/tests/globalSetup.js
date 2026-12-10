/**
 * Verify and prepare the isolated local PostgreSQL test database once per run.
 * This setup is deliberately fail-closed: tests never migrate or seed a remote
 * database, and all application test accounts are explicitly test-only.
 */
const path = require('path');
const dotenv = require('dotenv');

module.exports = async function globalSetup() {
  process.env.NODE_ENV = 'test';
  dotenv.config({ path: path.resolve(__dirname, '../.env.test') });

  const config = require('../src/config');
  const { assertLocalTestHost, assertTestDatabase } = require('../src/db/databaseGuard');
  const { getPgPool, closePgPool } = require('../src/db/pgPool');
  const { runPgMigrations } = require('../src/db/pgMigrator');
  const bcrypt = require('bcryptjs');

  const dbName = config.pg.database;
  const dbHost = config.pg.host;
  assertTestDatabase(dbName, 'Jest global setup');
  assertLocalTestHost(dbHost, 'Jest global setup');

  try {
    await runPgMigrations();

    const pool = getPgPool();
    const passwordHash = await bcrypt.hash('Bfa2026!Secure', 10);
    const accounts = [
      [1, 'BFA Test Super Admin', 'superadmin@bfa.com', 'SUPER_ADMIN', null, null],
      [2, 'BFA Test Admin', 'admin@bfa.com', 'ADMIN', null, null],
      [3, 'BFA Test Manager', 'manager@bfa.com', 'MANAGER', 1, null],
      [4, 'BFA Test Receptionist', 'receptionist@bfa.com', 'RECEPTIONIST', 1, null],
      [5, 'BFA Test Staff', 'staff@bfa.com', 'STAFF', 1, null],
      [6, 'BFA Test Agent', 'agent@bfa.com', 'AGENT', null, 1],
      [7, 'BFA Test Owner', 'owner@bfa.com', 'OWNER', null, null],
      [8, 'BFA Test Operations Manager', 'operationsmanager@bfa.com', 'OPERATIONS_MANAGER', 1, null],
    ];

    for (const [id, name, email, role, propertyId, agentId] of accounts) {
      await pool.query(
        `INSERT INTO users (id, name, email, password_hash, role, property_id, agent_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE')
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           password_hash = EXCLUDED.password_hash,
           role = EXCLUDED.role,
           property_id = EXCLUDED.property_id,
           agent_id = EXCLUDED.agent_id,
           status = 'ACTIVE',
           updated_at = CURRENT_TIMESTAMP`,
        [id, name, email, passwordHash, role, propertyId, agentId]
      );
    }

    // Explicit reviewer scope for controlled workflow tests only. This does
    // not assign production users or grant portfolio-wide owner visibility.
    for (const propertyId of [1, 2]) {
      await pool.query(
        `INSERT INTO user_property_assignments (user_id, property_id, is_primary, assigned_by_id)
         SELECT 7, $1, FALSE, 2 WHERE EXISTS (SELECT 1 FROM properties WHERE id = $1)
         ON CONFLICT (user_id, property_id) DO NOTHING`,
        [propertyId]
      );
    }

    // Preserve the deterministic test IDs on the next insert after this fixture set.
    await pool.query(
      `SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST(COALESCE((SELECT MAX(id) FROM users), 1), 1), TRUE)`
    );
  } finally {
    await closePgPool();
  }
};
