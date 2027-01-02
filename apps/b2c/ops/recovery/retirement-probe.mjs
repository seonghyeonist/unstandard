// Separate build for a remote alarm exercise. No Neon credential or outbound
// provider call. Never interpret this namespace's receipts as Neon evidence.
import {Retirement as Base} from "./retirement-worker.mjs";
export {default} from "./retirement-control.mjs";

export class Retirement extends Base {
  constructor(ctx, env) {
    if (env.SYNTHETIC_ORG_KEY || env.SYNTHETIC_ORG !== "org-mock") throw Error("probe_only");
    super(ctx, {...env, SYNTHETIC_ORG_KEY: "mock"});
    this.provider = async (url, options) => {
      const path = new URL(url).pathname;
      // A lost DELETE response is reconciled inside one invocation. Force
      // the first alarm to use its persisted retry before simulating deletion.
      if (path === "/api/v2/auth" && await ctx.storage.get("round") === 1) {
        return new Response(null, {status: 503});
      }
      if (path === "/api/v2/auth") return Response.json({auth_method: "api_key_org"});
      if (path === "/api/v2/users/me/organizations") return Response.json({organizations: [{
        id: "org-mock", plan: "free", name: "unstandard-synthetic-20261212-" + env.REHEARSAL_ID,
      }]});
      if (path === "/api/v2/organizations/org-mock/api_keys") return Response.json([{id: 1}]);
      const lease = await ctx.storage.get("lease");
      const id = "mock-" + env.REHEARSAL_ID;
      if (options.method === "DELETE") {
        if (!lease || !url.endsWith("/" + id)) throw Error("unexpected_mock_target");
        await ctx.storage.put("mockDeleted", true);
        throw Error("lost_mock_response");
      }
      const deleted = Boolean(await ctx.storage.get("mockDeleted"));
      const params = new URL(url).searchParams;
      const match = params.get("recoverable") === String(deleted) && !params.has("cursor");
      const pagination = lease && match ? {cursor: "mock+cursor/1"} : undefined;
      return Response.json({pagination, projects: !lease || !match ? [] : [{
        id, org_id: "org-mock", name: "unstandard-rehearsal-" + lease.run,
        pg_version: 17, created_at: new Date(lease.start + 1).toISOString(),
      }]});
    };
  }
}
