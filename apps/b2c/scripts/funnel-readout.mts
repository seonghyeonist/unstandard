import { connectDatabase, databaseTarget } from "../db/client.mts";

// Review aggregate evidence in a synthetic fixture database. No order, session, or room identifiers leave SQL.
if (!databaseTarget().local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") {
  throw new Error("Funnel rehearsal requires a disposable loopback database");
}
const {pool} = connectDatabase();
try {
  const {rows} = await pool.query(`
    with stage as (
      select payment_mode as mode, 'paid' as event, (paid_at at time zone 'UTC')::date as day, count(*) as total
        from b2c.orders where paid_at is not null group by payment_mode, day
      union all
      select mode, event, (recorded_at at time zone 'UTC')::date as day, count(*) as total
        from b2c.funnel_events group by mode, event, day
    )
    select mode, event, day::text, total from stage where mode in ('synthetic', 'sandbox') order by day, mode, event
  `);
  console.info(JSON.stringify(rows));
} finally {
  await pool.end();
}
