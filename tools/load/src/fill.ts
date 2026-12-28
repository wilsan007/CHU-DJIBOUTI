import { createPool } from "../../../services/api/src/db.ts";
import type { TestDatabase } from "../../../services/api/test/support/db.ts";

/**
 * Registre et historique FICTIFS, écrits en masse : `count` patients, une ancienne demande payée et deux lignes d'audit pour
 * chacun. Les garde-fous sont suspendus pour cette seule connexion, sur la base jetable de l'essai.
 */
export async function fillRegistry(db: TestDatabase, count: number): Promise<void> {
  const url = new URL(process.env.TEST_DATABASE_ADMIN_URL ?? "");
  url.pathname = `/${db.name}`;
  const pool = createPool(url.toString(), 1, { connectMs: 10_000, queryMs: 600_000 });
  const client = await pool.connect();
  try {
    await client.query("set session_replication_role = replica");
    await client.query("set jit = off");
    await client.query("create temp table people (id uuid, n int, encounter uuid, ord uuid)");
    await client.query(
      `insert into people select gen_random_uuid(), n, gen_random_uuid(), gen_random_uuid() from generate_series(1, $1::int) n`,
      [count],
    );
    // Noms fabriqués par syllabes : assez variés pour que la recherche par ressemblance travaille vraiment.
    await client.query(`
      with s as (select array['ba','de','fi','go','hu','ka','le','mi','no','ru','sa','te','wi','yo','za','dji'] a),
      named as (
        select p.id, p.n, initcap(a[1 + n % 16] || a[1 + (n / 16) % 16] || a[1 + (n / 256) % 16]) as g,
               initcap(a[1 + (n * 7) % 16] || a[1 + (n / 11) % 16] || a[1 + (n / 97) % 16] || a[1 + (n / 1013) % 16]) as f
          from people p, s)
      insert into identity.patients (id, identifier, kind, given_name, family_name, sex, birth_date, phone, phone_digits, name_norm, created_by)
      select id, 'FICTIF-' || n, 'regular', g, f, case when n % 2 = 0 then 'female' else 'male' end,
             date '1940-01-01' + (n % 30000), null, null, lower(g || ' ' || f), 'essai' from named`);
    await client.query(`
      insert into orders.service_orders (id, number, patient_id, encounter_id, status, placed_by, placed_at, released_at, released_by)
      select ord, 'FICTIF-O-' || n, id, encounter, 'completed', 'essai', now() - (1 + n % 700) * interval '1 day',
             now() - (1 + n % 700) * interval '1 day', 'essai' from people`);
    await client.query(`
      insert into orders.department_tickets (order_id, code, department_code, status, released_by, released_at, completed_by, completed_at)
      select ord, 'FICTIF-T-' || n, 'CONS', 'completed', 'essai', now() - (1 + n % 700) * interval '1 day', 'essai',
             now() - (1 + n % 700) * interval '1 day' from people`);
    await client.query(`
      insert into billing.invoices (kind, number, order_id, order_number, patient_id, payer_code, total, patient_amount, payer_amount, status, issued_by, issued_at, paid_at)
      select 'invoice', 'FICTIF-F-' || n, ord, 'FICTIF-O-' || n, id, 'DIRECT', 1000, 1000, 0, 'paid', 'essai',
             now() - (1 + n % 700) * interval '1 day', now() - (1 + n % 700) * interval '1 day' from people`);
    await client.query(`
      insert into audit.log (at, actor_id, action, entity_type, entity_id, patient_id)
      select now() - (1 + n % 700) * interval '1 day', 'essai', 'patient.read', 'patient', id::text, id
        from people, generate_series(1, 2)`);
    await client.query("analyze");
  } finally {
    client.release(true);
    await pool.end();
  }
}
