import { connectDatabase, databaseTarget } from "../db/client.mts";
import { initializeRelationshipDeletionLog, openRelationshipDeletionLog } from "../server/relationship-deletion-log.mts";
import { purgeExpiredRelationships, replayRelationshipDeletions, verifyRelationshipReplay } from "../server/relationship-retention.mts";

if (!databaseTarget().local || process.env.B2C_PURGE_CONFIRM !== "disposable-loopback") {
  throw new Error("Relationship purge requires explicit confirmation and a disposable loopback database");
}
const [command = "purge", ...extra] = process.argv.slice(2);
const path = process.env.B2C_RELATIONSHIP_DELETION_LOG;
const lineage = process.env.B2C_RELATIONSHIP_LINEAGE;
if (!path || extra.length || !["initialize", "purge", "replay", "verify", "checkpoint"].includes(command)) {
  throw new Error("Set B2C_RELATIONSHIP_DELETION_LOG and use initialize, purge, replay, verify or checkpoint");
}
// CLI maintenance and restore always require an explicit lineage. Legacy unbound logs
// are supported only by the low-level local test helper, never by this entrypoint.
if (!lineage) throw new Error("relationship_lineage_required");
if (command === "initialize") {
  initializeRelationshipDeletionLog(path, lineage);
} else {
  const log = openRelationshipDeletionLog(path, command !== "purge", lineage);
  try {
    if (command === "checkpoint") {
      console.info(JSON.stringify(log.checkpoint()));
    } else {
      const run = async () => {
        const {db, pool} = connectDatabase();
        try {
          if (command === "replay") {
            console.info(JSON.stringify(await replayRelationshipDeletions(db, log)));
          } else {
            const result = command === "verify" ? await verifyRelationshipReplay(db, log) : await purgeExpiredRelationships(db, log);
            console.info(JSON.stringify(result));
            if (result.remaining) process.exitCode = 75;
          }
        } finally {
          await pool.end();
        }
      };
      if (command === "purge") {
        await run();
      } else {
        // Bind the external checkpoint and all paginated reads to one SQLite snapshot.
        await log.withReadSnapshot(async () => {
          if (log.checkpoint().sha256 !== process.env.B2C_RELATIONSHIP_CHECKPOINT) {
            throw new Error("relationship_deletion_log_checkpoint_mismatch");
          }
          await run();
        });
      }
    }
  } finally {
    log.close();
  }
}
