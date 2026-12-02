# P7-A · relationship deletion and restore

Baseline 103e6be459df857beba8ed6a728da1e23e88bc4c passed [product CI](https://github.com/seonghyeonist/unstandard/actions/runs/46795172850/job/143167402613). Node 31/31, PG17 26/26, zero skips. The PG17 restore test drained 104 expired rooms, retained one valid control, and observed zero remaining and zero deletes on the second replay. The job also exercised malformed IDs, missing lineage, stale checkpoints, an interruption after durable append, and a held order lock.

The subsequent patch pins the externally supplied hash check and every paginated read to one read-only SQLite transaction. A regression exercises a competing SQLite writer and verifies release on failure. This protects a single read snapshot. The production freshness authority, exclusive maintenance lease spanning restore and cutover, filesystem failure matrix, and authenticated off-host storage are open.

Product v4 specifies access ending at 14 elapsed days and daily physical deletion. Scheduling at 02:15 UTC allows up to roughly 24 hours in normal operation and longer during faults. Before release, review both statements and the actual failure SLO against the applicable [privacy deletion duty](https://law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029335625).
