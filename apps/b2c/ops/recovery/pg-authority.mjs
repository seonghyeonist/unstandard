import {sign, verify} from "node:crypto";
import {handleRecoveryRequest} from "../../server/recovery-coordinator.mjs";
import {recoveryReceiptHash} from "../../server/recovery-receipt.mjs";

const message = head => Buffer.from(JSON.stringify(["v12-checkpoint",head.lineage,head.generation,head.receiptHash]));

// One checked-out client per request. The gateway holds no ledger decryption key.
// Admission, verifier, maintenance and operator clients never receive a SQL role.
export function pgStorage(client, lineage, signingKey, verifyKey) {
  if (signingKey?.asymmetricKeyType !== "ed25519" || verifyKey?.asymmetricKeyType !== "ed25519" ||
      signingKey.type !== "private" || verifyKey.type !== "public") throw Error("invalid_checkpoint_keys");
  const query = (sql, args = []) => client.query(sql, [lineage, ...args]);
  async function checked(head) {
    if (head.lineage !== lineage || await recoveryReceiptHash(head,head.previousReceiptHash) !== head.receiptHash ||
        !verify(null,message(head),verifyKey,Buffer.from(head.signature,"base64"))) throw Error("bad_signed_receipt");
    return head;
  }
  return {async transaction(work) {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    try {
      await query("select pg_advisory_xact_lock(hashtextextended($1,0))");
      const result = await work({
        async get(key) {
          if (key === "active") return (await query("select value from control.locks where lineage=$1")).rows[0]?.value;
          if (key === "head") {
            const head = (await query(`select value from control.journal where lineage=$1 and key like 'head:%'
              order by (value->>'generation')::bigint desc limit 1`)).rows[0]?.value;
            return head && checked(head);
          }
          return (await query("select value from control.journal where lineage=$1 and key=$2",[key])).rows[0]?.value;
        },
        async put(key,value) {
          if (key === "active") {
            await query(`insert into control.locks values($1,$2)
              on conflict(lineage) do update set value=excluded.value`,[value]);
            return;
          }
          if (key === "head") {
            key += ":" + value.generation;
            value = await checked({...value,signature:sign(null,message(value),signingKey).toString("base64")});
          } else if (key.startsWith("receipt:")) {
            await query("insert into control.deletions select $1,unnest($2::text[]),$3",[value.addedTags,value.generation]);
          } else if (!key.startsWith("used:")) throw Error("invalid_authority_write");
          await query("insert into control.journal values($1,$2,$3)",[key,JSON.stringify(value)]);
        },
        async delete(key) {
          if (key !== "active" || (await query("delete from control.locks where lineage=$1")).rowCount !== 1)
            throw Error("invalid_authority_release");
        },
      });
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }};
}

export function authorize(client, env, request, signingKey, verifyKey) {
  return handleRecoveryRequest(pgStorage(client,env.RECOVERY_LINEAGE,signingKey,verifyKey),env,request);
}
