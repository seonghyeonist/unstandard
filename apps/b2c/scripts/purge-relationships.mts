import { connectDatabase, databaseTarget } from "../db/client.mts";
import { initializeRelationshipDeletionLog, openRelationshipDeletionLog } from "../server/relationship-deletion-log.mts";
import { purgeExpiredRelationships, replayRelationshipDeletions } from "../server/relationship-retention.mts";

if (!databaseTarget().local || process.env.B2C_PURGE_CONFIRM !== "disposable-loopback") {
  throw new Error("Relationship purge requires explicit confirmation and a disposable loopback database");
}
const [command = "purge", ...extra] = process.argv.slice(2);
const path = process.env.B2C_RELATIONSHIP_DELETION_LOG;
if (!path || extra.length || !["initialize", "purge", "replay"].includes(command)) {
  throw new Error("Set B2C_RELATIONSHIP_DELETION_LOG and use initialize, purge or replay");
}
if (command === "initialize") {
  initializeRelationshipDeletionLog(path);
} else {
  const log = openRelationshipDeletionLog(path, command === "replay");
  const {db, pool} = connectDatabase();
  try {
    if (command === "replay") {
      console.info(JSON.stringify(await replayRelationshipDeletions(db, log)));
    } else {
      const result = await purgeExpiredRelationships(db, log);
      console.info(JSON.stringify(result));
      if (result.remaining) process.exitCode = 75;
    }
  } finally {
    await pool.end();
    log.close();
  }
}
