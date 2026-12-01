import { connectDatabase, databaseTarget } from "../db/client.mts";
import { initializeRelationshipDeletionLog, openRelationshipDeletionLog } from "../server/relationship-deletion-log.mts";
import { purgeExpiredRelationships, replayRelationshipDeletions, verifyRelationshipReplay } from "../server/relationship-retention.mts";

if (!databaseTarget().local || process.env.B2C_PURGE_CONFIRM !== "disposable-loopback") {
  throw new Error("Relationship purge requires explicit confirmation and a disposable loopback database");
}
const [command = "purge", ...extra] = process.argv.slice(2);
const path = process.env.B2C_RELATIONSHIP_DELETION_LOG;
const lineage = process.env.B2C_RELATIONSHIP_LINEAGE;
if (!path || extra.length || !["initialize", "purge", "replay", "verify"].includes(command)) {
  throw new Error("Set B2C_RELATIONSHIP_DELETION_LOG and use initialize, purge, replay or verify");
}
if (command === "initialize") {
  initializeRelationshipDeletionLog(path, lineage);
} else {
  if (command === "verify" && !lineage) throw new Error("relationship_lineage_required");
  const log = openRelationshipDeletionLog(path, command !== "purge", lineage);
  const {db, pool} = connectDatabase();
  try {
    if (command === "replay") {
      console.info(JSON.stringify(await replayRelationshipDeletions(db, log)));
    } else if (command === "verify") {
      const result = await verifyRelationshipReplay(db, log);
      console.info(JSON.stringify(result));
      if (result.remaining) process.exitCode = 75;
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
