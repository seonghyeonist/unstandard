import { connectDatabase, databaseTarget } from "../db/client.mts";
import { runPersonalCardJobs } from "../server/personal-card-worker.mts";

if (!databaseTarget().local || process.env.B2C_DB_FIXTURES !== "disposable-loopback") {
  throw new Error("Card job runner requires a disposable loopback database");
}
const {db, pool} = connectDatabase();
try {
  await runPersonalCardJobs(db);
} finally {
  await pool.end();
}
