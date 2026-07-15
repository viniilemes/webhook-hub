'use strict';

const fs = require('fs');
const path = require('path');
const { pool } = require('./pool');
const logger = require('../utils/logger');

/**
 * Aplica o schema.sql. Idempotente (usa CREATE ... IF NOT EXISTS).
 */
async function migrate() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  logger.info('Aplicando schema do banco de dados...');
  await pool.query(sql);
  logger.info('Schema aplicado com sucesso.');
}

// Permite rodar via `npm run migrate`
if (require.main === module) {
  migrate()
    .then(() => pool.end())
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error('Falha na migração', { error: err.message });
      process.exit(1);
    });
}

module.exports = { migrate };
