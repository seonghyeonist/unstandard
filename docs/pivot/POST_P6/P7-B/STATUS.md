# P7-B · hosting ADR and cost worksheet

Prefer a protected single Docker host for the app and a separately authorized single maintenance process, a dedicated Neon PG17 project, and an off-host checkpoint/deletion journal in an independent restore domain. Separate service credentials, close direct ingress, require TLS and access control at the proxy, and pin the image digest. Keep AI off. No provider change was made.

| Candidate | Known monthly components in USD unless specified | Conditions |
|---|---|---|
| Small Docker host + independent store + Neon | Host quote + volumes + off-host storage/requests + Neon + alerts/egress + tax/FX | Topology preferred. $7 is a planning input. Region/instance/stock and all-in hard cap are open. |
| Render web + dedicated Render worker | $7 Starter web + $7 Starter worker + disk GB × published disk rate + replica + Neon + usage/tax; substitute $25 for each Standard instance required by sizing | A worker can mount its own disk. Web and worker cannot share a Render disk. Render Cron cannot mount it. |
| Vercel Pro web + separate runtime and append store | $20 Pro base + external worker/compute + durable append/checkpoint + Neon + billable usage/tax | Hobby is for non-commercial use. Public web immediately depends on a separate worker and durable store; keep as fallback. |

Neon Launch compute at $0.106/CU-hour implies $19.345 for 0.25 CU continuously active for 730 hours, before storage/history/network. Subscription tier, free entitlement and spend controls have to be read from the target account, along with a budget that also covers scaling and backup retention. Existing Neon P2 is Ohio PG17, 0.25 CU, 300-second suspension and 6-hour history. Render's existing Ohio Free P2 service is on the P2 branch with automatic deploy and PR Preview off. The connected Vercel search shows Alpha only. The Polar organization is visible but capability/onboarding state is not evidence of production readiness. Account invoices, future spend and a new-product quota are unverified.

Sources: [Render pricing](https://render.com/pricing), [disk limitations](https://render.com/docs/disks), [Cron](https://render.com/docs/cronjobs), [Vercel pricing](https://vercel.com/pricing), [Neon published compute pricing](https://neon.com/blog/major-compute-price-reduction-on-neon).
