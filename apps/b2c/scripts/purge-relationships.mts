import { connectDatabase, databaseTarget } from "../db/client.mts";
import { purgeExpiredRelationships } from "../server/relationship-retention.mts";

if (!databaseTarget().local || process.env.B2C_PURGE_CONFIRM !== "disposable-loopback") {
  throw new Error("Relationship purge requires explicit confirmation and a disposable loopback database");
}
const {db, pool} = connectDatabase();
try {
  let batch: number;
  let total = 0;
  do {
    batch = await purgeExpiredRelationships(db);
    total += batch;
  } while (batch === 100);
  console.info(JSON.stringify({purgedRooms: total}));
} finally {
  await pool.end();
}
