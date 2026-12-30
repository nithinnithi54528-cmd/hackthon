const { Pool } = require('pg');
const config = require('./config');

let pool = null;

function isPgConfigured() {
  return Boolean(
    config.databaseUrl &&
      !config.databaseUrl.includes('[YOUR-DATABASE-PASSWORD]') &&
      config.databaseUrl.startsWith('postgresql://')
  );
}

function getPgPool() {
  if (!isPgConfigured()) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: config.databaseUrl,
      ssl: config.databaseUrl.includes('supabase.co')
        ? { rejectUnauthorized: false }
        : undefined,
    });
  }
  return pool;
}

async function testPgConnection() {
  if (!isPgConfigured()) {
    return {
      configured: false,
      connected: false,
      message: 'DATABASE_URL contains placeholder password or is not set.',
    };
  }
  try {
    const p = getPgPool();
    const res = await p.query('SELECT NOW() AS now, current_database() AS db');
    return {
      configured: true,
      connected: true,
      database: res.rows[0].db,
      server_time: res.rows[0].now,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      error: err.message,
    };
  }
}

module.exports = { isPgConfigured, getPgPool, testPgConnection };
