async function ensureDatabase({ pool, createConnection, env = process.env }) {
  const dbName = String(env.DB_NAME || '').trim();
  if (!dbName) {
    throw new Error('DB_NAME environment variable is required.');
  }

  try {
    await pool.query('SELECT 1');
    return;
  } catch (err) {
    if (err.code !== 'ER_BAD_DB_ERROR') {
      throw err;
    }
  }

  const conn = await createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER,
    password: env.DB_PASSWORD
  });

  try {
    const safeDbName = dbName.replace(/`/g, '``');
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${safeDbName}\``);
  } finally {
    await conn.end();
  }
}

module.exports = { ensureDatabase };
