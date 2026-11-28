import { connectDatabase, databaseTarget } from "../db/client.mts";

// Review aggregate evidence in a synthetic fixture database. No order, session, or room identifiers leave SQL.
if (!databaseTarget().local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") {
  throw new Error("Funnel rehearsal requires a disposable loopback database");
}
const {pool} = connectDatabase();
try {
  const {rows} = await pool.query(`
    with stage(mode, event, total) as (
      select payment_mode, 'paid', count(*) from b2c.orders where paid_at is not null group by payment_mode
      union all select payment_mode, 'checkout_created', count(*) from b2c.orders
        where payment_mode is not null and provider_tx is not null group by payment_mode
      union all select o.payment_mode, 'solo_ready', count(distinct o.id) from b2c.orders o
        join b2c.rooms r on r.order_id = o.id join b2c.cards c on c.room_id = r.id
        where c.kind = 'personal' group by o.payment_mode
      union all select o.payment_mode, 'invite_claim', count(distinct o.id) from b2c.orders o
        join b2c.rooms r on r.order_id = o.id join b2c.invites i on i.room_id = r.id
        where i.used_at is not null group by o.payment_mode
      union all select o.payment_mode, 'pair_submit', count(distinct o.id) from b2c.orders o
        join b2c.rooms r on r.order_id = o.id join b2c.submissions s on s.room_id = r.id group by o.payment_mode
      union all select o.payment_mode, 'agreement', count(distinct o.id) from b2c.orders o
        join b2c.rooms r on r.order_id = o.id join b2c.cards c on c.room_id = r.id
        where c.kind = 'shared' group by o.payment_mode
      union all select o.payment_mode, 'checkin', count(distinct o.id) from b2c.orders o
        join b2c.rooms r on r.order_id = o.id join b2c.checkins c on c.room_id = r.id group by o.payment_mode
    )
    select mode, event, total from stage where mode in ('synthetic', 'sandbox') order by mode, event
  `);
  console.info(JSON.stringify(rows));
} finally {
  await pool.end();
}
