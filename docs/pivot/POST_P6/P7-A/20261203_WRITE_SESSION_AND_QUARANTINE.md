# 복원 쓰기 세션과 격리 검증

## 실행 경계

원격 삭제 재생은 기존 loopback 삭제 CLI와 독립된 명령이다. 깨끗한 Git 체크아웃, 실행 SHA, 격리 Neon 대상, 영수증과 기록 수, 원장 세대와 해시, 만료 시간, DB 마이그레이션 해시, 작업 ID와 fencing token의 일치를 요구한다. 사전 검증과 재생 트랜잭션은 TLS로 인증한 동일한 직접 PostgreSQL 클라이언트를 사용한다. 클라이언트 재연결 경로는 없다.

프로비저닝 주체는 연결 권한과 승인 테이블을 제어한다. 운영 인입을 닫고 앱, 스케줄러, 연결 풀과 마이그레이션 도구를 중지한다. PITR 이후 승인된 자식 브랜치에만 새 대상 마커를 설정한다. DB에서 PUBLIC 및 다른 비관리 LOGIN 역할의 실효 CONNECT를 회수하고 기존 연결을 종료한다. 관리자 접속도 종료한 뒤 재생을 시작한다. 작업 중 권한과 대상 변경을 금지하는 운영자 통제가 필요하다. PostgreSQL 및 공급자 관리자는 신뢰 경계 내부에 있다.

- 관리자 소유 `b2c_recovery.target_identity(singleton boolean primary key check (singleton), lineage uuid not null, target_id uuid not null)`
- 관리자 소유 `b2c_recovery.replay_approval(singleton boolean primary key check (singleton), approval_hash text not null, expires_at timestamptz not null)`
- `approval_hash`는 승인 JSON에 대한 `recoveryApprovalHash` 결과를 사용한다. 최신 마이그레이션 값은 `b2c_migration.__drizzle_migrations`의 최신 hash다.
- 복원 로그인에 위 두 테이블과 마이그레이션 이력의 SELECT, `rooms`와 `recovery_tokens`의 SELECT 및 DELETE, `jobs`의 SELECT와 `payload, finished_at, lease_until` UPDATE만 부여한다. DB CONNECT와 필요한 스키마 USAGE를 별도로 부여한다. 원장과 정산 테이블에 쓰기 권한을 주지 않는다.

`apps/b2c`에서 `B2C_RECOVERY_CONFIRM=isolated-neon-replay node scripts/replay-neon-recovery.mts --execute /absolute/path/to/approval.json`로 실행한다. 승인 파일에는 authority, operationId, checkpoint, target, revision, migration, fencingToken을 넣는다. DB URL, API 키, 운영자 토큰 및 암호화 키는 별도 환경변수로 주입한다. 이 명령은 이미 복원된 자식 브랜치에서 삭제 재생을 수행한다. 합성 리허설에서는 `--execute /absolute/path/to/approval.json --rehearsal`을 사용한다. 이 모드는 공급자 메타데이터에서 생성 후 24시간 이내의 유효한 브랜치 만료를 확인하고, 복원 개시 전에 취득한 원장 승인과 동일한 DB 연결에서 두 트랜잭션을 실행한다. 첫 트랜잭션의 변경 전에 합성 방 104건이 존재해야 한다. 두 번째 트랜잭션은 방·복구 토큰·작업 잔재가 모두 없을 때만 재생하며, 건수와 두 커밋의 UTC 시각을 반환한다. 이 시각은 PITR 개시나 서비스 재개를 포함하지 않는다. PITR 자원 생성과 실제 관리자 권한 회수는 별도 승인 대상 준비 단계다.

재생의 전체 묶음이 한 트랜잭션에서 실행된다. 같은 DB의 동시 복원은 트랜잭션 자문 잠금으로 거부된다. 다른 역할의 유효 CONNECT, 기존 DB 세션, prepared transaction, 정산 쓰기 권한 또는 승인 불일치가 확인되면 쓰기를 거부한다. 트랜잭션은 쓰기 직전과 커밋 직전에 세션, 승인, 공급자, 원격 작업 및 영수증을 다시 확인한다. 실패하면 트랜잭션을 롤백하고 DB 인입과 원격 작업 소유권을 유지한다. PostgreSQL과 원격 권한 저장소 사이의 분산 커밋은 없다.

커밋 성공이나 연결 상실로 결과가 불명확한 경우에도 자동 접근 재개는 없다. 복원 러너와 원장 발행자에게 제공하지 않은 검증 토큰을 별도 검증 주체에 주입한다. 별도 검증 주체가 삭제 대상 잔존·정상 대조군·정산 보존·반복 재생 결과를 확인하고 원장의 `verifying → verified` 전이와 성공 해제를 수행한 뒤에만 권한을 복구한다. 복원 시작 후 격리한 작업도 러너 종료와 대상 처분을 독립 검증한 뒤 검증 토큰으로 중단 해제한다. 실패 상태에서 관리자 임의 해제를 운영 재개로 처리하지 않는다.

## 재현

- `npm run check` 및 `npm --prefix apps/b2c run check`
- 격리 PG17에서 `npm run db:migrate` 및 `npm run test:db`를 실행한다. `B2C_DB_FIXTURES=disposable-loopback` 및 테스트용 브라우저와 pg_dump/pg_restore가 필요하다.
- `recovery-target.integration.mts`는 유효한 앱 역할, 잔존 세션, 재접속 거부, 오래된 fencing token, 동시 재생, 커밋 직전 원격 승인 상실 후 롤백, 정상 재생, 반복 0건, 대조군 및 정산 보존을 확인한다.

### 12월 4일 합성 리허설 승인 필드

`target.rehearsal`에 원천에서 기록한 `restorePointUtc`, `firstDeletionUtc`, 유효한 합성 주문의 `activeOrderId`, 재삭제 대상에 속한 합성 결제 주문의 `settlementOrderId`를 넣은 다음 승인 해시를 계산한다. UTC 시각은 초 이하 최대 9자리까지 보존한다. Neon의 `branch.parent_timestamp`가 승인 복원점과 같고 그 시각이 첫 삭제보다 빨라야 한다. 리허설 로그인에는 대상 합성 DB의 주문 및 결제 이벤트 SELECT가 필요하다. 각 재생 트랜잭션에서 쓰기 전과 커밋 직전, 활성 방·결제 주문·결제 이벤트를 같은 세션으로 읽고 최초 상태와 비교한다. 원격 성공 출력의 `restorePointUtc`는 DB 복원점이며 독립 원장의 삭제 보장 시각과 서비스 재개 시각은 별도로 수집한다.

PITR 전에 외부 원장 `/acquire`로 작업을 확보하고 영수증을 포함한 `/transition`으로 `locked → restoring`을 기록한다. PITR 후 위 CLI는 같은 작업에 대해 `restoring → replaying` 전이를 원자적으로 획득한 뒤 쓰기를 시작하고, 모든 재생 트랜잭션이 성공한 뒤 `verifying`으로 넘긴다. 성공이나 오류에서 자동 해제하지 않는다. 원장과 러너가 같은 프로토콜을 사용해야 하므로 분리된 합성 원장에서 먼저 검증한다.

재생 CLI는 PostgreSQL이 커밋 성공을 응답한 직후 `recovery_replay_committed` 이벤트를 stderr에 기록한다. 이벤트는 SHA, 단계, UTC 시각과 합계만 담는다. 이후 반복 재생이나 원장 전이가 실패해도 앞선 커밋 이벤트는 대조에 사용할 수 있다. 프로세스 또는 연결이 끊겨 이벤트가 없다면 DB 결과는 미확정으로 유지한다. 최종 성공 JSON은 원장이 `verifying` 전이를 확인한 뒤 stdout에 기록하며, 앱 재개는 독립 검증 이후에만 수행한다.
