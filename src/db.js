import pg from 'pg';

// Quantidades e valores cabem com folga em Number. Data sem hora fica como texto, para não mudar de dia com o fuso.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (d) => d);

export function createDb(url) {
  const pool = new pg.Pool({ connectionString: url });
  return {
    pool,
    // Tudo que é de uma empresa passa por aqui: o banco só mostra as linhas dela.
    async tenant(tenantId, fn) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        await c.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
        const r = await fn(c);
        await c.query('commit');
        return r;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}
