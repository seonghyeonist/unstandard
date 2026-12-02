# Independent B2C protected rehearsal budget · December 2, 2026

The proposed base is **USD 7/month before tax, FX and overages**. Use one Lightsail Linux public IPv4 bundle (1 GB) for the AI-off app, a new Neon Free PG17 project, and a separate Cloudflare Workers Free SQLite Durable Object for the encrypted snapshot and control state. Cloudflare does not receive the DB secret or decryption key. Retaining a single bounded snapshot avoids a separate storage subscription during protected rehearsal. A regional quote, billing account, effective allowances and tax are still required. Treat the remaining USD 3 as contingency. The estimates are not a provider-side hard cap.

| Item | Planning cost | Cost controls |
|---|---:|---|
| Lightsail 1 GB public IPv4 | USD 7 | One instance only. No load balancer, paid monitoring, extra disk, unattached static IP or automated snapshots in the first protected rehearsal. Verify the regional quote and RAM under load. Delete the disposable instance at rehearsal end. |
| Dedicated Neon PG17 Free | USD 0 within limits | 100 CU-hours/project/month, 1 GB/project and six-hour instant restore per current published terms. Keep scale-to-zero enabled. Do not upgrade when the budget would be exceeded. Independently measure database backups and the rehearsal's RTO/RPO. |
| SQLite Durable Object, Workers Free | USD 0 within limits | No Workers Paid upgrade or store subscription required for the small encrypted snapshot; verify plan, request limits and privileges on the actual account. |
| Total | USD 7 before variable items | No purchase in this execution. Require owner approval of provider/region, pricing and billing controls before provisioning. |

At 0.25 CU and a five-minute idle window, sweeping every six minutes can consume about 152 CU-hours in a 730-hour month even without user traffic. A 20-minute idle sweep instead budgets around 46 CU-hours in a simplified idle calculation, leaving around 54 CU-hours for traffic and maintenance. The default is unchanged for existing deployments. Set B2C_IDLE_CARD_SWEEP_MINUTES=20 on the protected rehearsal, use /healthz for frequent liveness checks, and sample database readiness only when needed. The estimate assumes each sweep starts a fresh five-minute residency and excludes scheduled work, readiness probes, requests and bursts. Record real CU usage and queue recovery latency before extending the run.

Sources: [Lightsail pricing](https://aws.amazon.com/lightsail/pricing/), [Neon Free allowances](https://neon.com/blog/neon-free-plan-1-gb-per-project), [Cloudflare Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
