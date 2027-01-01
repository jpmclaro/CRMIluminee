import crypto from 'node:crypto';
import { hashPassword } from './auth.js';
import { Refused } from './inbox.js';
import { AVAILABLE, can } from './roles.js';

// Sem letras e números que se confundem, para ditar ou copiar à mão.
const ABC = 'abcdefghjkmnpqrstuvwxyz23456789';
const tempPassword = () => Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ABC[crypto.randomInt(ABC.length)]).join('')).join('-');

export function createTeam(db) {
  const check = (role) => { if (!AVAILABLE.includes(role)) throw new Refused('Este perfil ainda não está disponível'); };
  const log = (c, me, detail) => c.query("insert into events (tenant_id, user_id, kind, detail) values ($1, $2, 'equipe', $3)", [me.tenantId, me.id, detail]);
  // Ninguém muda o próprio acesso: assim sempre sobra uma dona ativa.
  async function other(c, me, id) {
    if (id === me.id) throw new Refused('Você não pode mudar o seu próprio acesso');
    // Uma mudança por vez na empresa, senão duas donas poderiam se bloquear ao mesmo tempo.
    await c.query('select pg_advisory_xact_lock(hashtextextended($1, 2))', [me.tenantId]);
    const { rows: [self] } = await c.query('select 1 from users where id = $1 and active and role = $2', [me.id, 'dona']);
    const { rows: [u] } = await c.query('select id, name, role, active from users where id = $1 and tenant_id = $2', [id, me.tenantId]);
    if (!self || !u) throw new Refused('Pessoa não encontrada');
    return u;
  }
  return {
    list: (me) => db.tenant(me.tenantId, async (c) =>
      (await c.query('select id, name, email, role, active from users where tenant_id = $1 order by name, id', [me.tenantId])).rows),

    // Quem pode ficar responsável por uma conversa.
    attendants: (me) => db.tenant(me.tenantId, async (c) =>
      (await c.query('select id, name, role from users where tenant_id = $1 and active order by name, id', [me.tenantId])).rows
        .filter((u) => can(u.role, 'conversas')).map(({ id, name }) => ({ id, name }))),

    async add(me, { name, email, role }) {
      check(role);
      name = name.trim(); email = email.trim().toLowerCase();
      if (!name || !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Refused('Confira o nome e o e-mail');
      const password = tempPassword();
      const hash = await hashPassword(password);
      try {
        await db.tenant(me.tenantId, async (c) => {
          await c.query('insert into users (tenant_id, email, name, password_hash, role) values ($1, $2, $3, $4, $5)', [me.tenantId, email, name, hash, role]);
          await log(c, me, { acao: 'adicionou', nome: name, perfil: role });
        });
      } catch (e) {
        if (e.code === '23505') throw new Refused('Não foi possível usar este e-mail. Tente outro.');
        throw e;
      }
      return { password };
    },

    update: (me, id, { role, active }) => db.tenant(me.tenantId, async (c) => {
      const u = await other(c, me, id);
      if (role !== undefined && role !== u.role) check(role);
      await c.query('update users set role = coalesce($3, role), active = coalesce($4, active) where id = $1 and tenant_id = $2', [id, me.tenantId, role ?? null, active ?? null]);
      if (active === false) await c.query('delete from sessions where user_id = $1', [id]);
      if (role !== undefined && role !== u.role) await log(c, me, { acao: 'mudou o perfil', nome: u.name, de: u.role, para: role });
      if (active !== undefined && active !== u.active) await log(c, me, { acao: active ? 'liberou o acesso' : 'bloqueou o acesso', nome: u.name });
      return { ok: true };
    }),

    async resetPassword(me, id) {
      const password = tempPassword();
      const hash = await hashPassword(password);
      await db.tenant(me.tenantId, async (c) => {
        const u = await other(c, me, id);
        await c.query('update users set password_hash = $3 where id = $1 and tenant_id = $2', [id, me.tenantId, hash]);
        await c.query('delete from sessions where user_id = $1', [id]);
        await log(c, me, { acao: 'criou nova senha', nome: u.name });
      });
      return { password };
    },
  };
}
