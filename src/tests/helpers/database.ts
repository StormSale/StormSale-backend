import { execFileSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';

/**
 * Starts a throwaway real PostgreSQL server and applies the real Prisma
 * migrations, so tests exercise exactly what production runs (constraints,
 * foreign keys, transactions) — no hand-written database fake.
 */

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export async function startTestDatabase() {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stormsale-pg-'));
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port,
    user: 'postgres',
    password: 'postgres',
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('stormsale_test');

  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/stormsale_test?schema=public`;
  const prismaBin = path.join(__dirname, '../../../node_modules/.bin/prisma');
  execFileSync(prismaBin, ['migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });

  return {
    url,
    async stop() {
      await pg.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
