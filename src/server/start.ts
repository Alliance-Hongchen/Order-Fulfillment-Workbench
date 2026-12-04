import { createApp } from './app.js';
import { createPool } from './database/connection.js';
import { jsonLogger, technicalError } from './http/logging.js';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const pool = createPool();
pool.on('error', (error) => jsonLogger({ event: 'database_pool_error', ...technicalError(error) }));
const server = createApp(pool).listen(port, host, () => jsonLogger({ event: 'listening', host, port }));
server.on('error', (error) => {
  jsonLogger({ event: 'server_error', ...technicalError(error) });
  process.exitCode = 1;
  void pool.end();
});

function stop() {
  server.close(() => { void pool.end(); });
}

process.once('SIGTERM', stop);
process.once('SIGINT', stop);
