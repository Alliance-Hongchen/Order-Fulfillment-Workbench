import { createPool } from './connection.js';
import { migrate, seed } from './initialize.js';

const action = process.argv[2];
if (action !== 'migrate' && action !== 'seed') throw new Error('Expected migrate or seed');
const pool = createPool();
try {
  await (action === 'migrate' ? migrate(pool) : seed(pool));
  console.log(JSON.stringify({ event: 'database_setup', action, status: 'complete' }));
} finally {
  await pool.end();
}
