import fs from 'node:fs/promises';
import pg from 'pg';

const dir = new URL('../db/', import.meta.url);

// Roda com o usuário administrador. A aplicação usa crm_app, que não ignora a separação por empresa.
export async function migrate(adminUrl, appPassword) {
  if (!appPassword) throw new Error('Defina APP_DB_PASSWORD');
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query('select pg_advisory_lock(727001)');
    const { rowCount } = await c.query("select 1 from pg_roles where rolname = 'crm_app'");
    await c.query(`${rowCount ? 'alter' : 'create'} role crm_app login nosuperuser nobypassrls password ${c.escapeLiteral(appPassword)}`);
    await c.query('create table if not exists migrations (name text primary key, at timestamptz default now())');
    for (const name of (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      if ((await c.query('select 1 from migrations where name = $1', [name])).rowCount) continue;
      await c.query('begin');
      try {
        await c.query(await fs.readFile(new URL(name, dir), 'utf8'));
        await c.query('insert into migrations (name) values ($1)', [name]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw e;
      }
    }
  } finally {
    await c.end();
  }
}
