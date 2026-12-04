import { existsSync } from 'node:fs';
import { createApp } from '../../src/server/app.js';
import { migrate } from '../../src/server/database/initialize.js';
import { assertTestDatabase, createTestPool } from './database.js';

if (!existsSync('dist/web/index.html')) throw new Error('Run npm run build before Chromium tests.');
const pool = createTestPool('ofw_e2e_http');
await assertTestDatabase(pool);
await migrate(pool);
const server = createApp(pool).listen(Number(process.env.E2E_PORT ?? 4177), '127.0.0.1');

process.once('SIGTERM', () => server.close(() => { void pool.end(); }));
