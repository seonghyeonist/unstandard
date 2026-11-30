# UNSTANDARD B2C P4·P5 실행 기록

2026-12-01 KST · [제품 Draft #101](https://github.com/seonghyeonist/unstandard/pull/101)

## 기준과 범위

제품 시작점은 `54ef871c0461cd8fafe1e85648200068a23baeb5`이며 P2 Draft #100의 `a0b0d25d5b58139c201381206ad8fc48b2d92b78`를 조상으로 포함한다. 전회 P2는 [Sandbox 결제·전액 환불](https://github.com/seonghyeonist/unstandard/actions/runs/46344806399/job/141605000198)과 [거래 종료 대조](https://github.com/seonghyeonist/unstandard/actions/runs/46345362950/job/141606277721)를 각각 통과했다. 이번 검증은 일회용 PG17과 합성 주문·브라우저 컨텍스트에서 수행했다. 추가 지출은 USD 0이다.

| 단계 | 실제·합성·환경 | KST 관찰시각 | SHA·run/job·명령 | 기대값과 관찰값 | 판정 | 다음 동작 |
|---|---|---|---|---|---|---|
| P2 참고 | 이전 Polar Sandbox | 11-30 12:07–12:11 | `7141b09`, 46344806399 / 141605000198, 종료 대조 46345362950 / 141606277721 | 같은 주문 USD 9.79 승인·전액 환불, 서명 이벤트와 접근 철회 기록 | VERIFIED PASS · 이전 실행 | 거래 기록 보존 |
| P4 | 합성 HTTP·PG17·Chromium 360px | 12-01 08:07–08:17 | `test:db`의 invite reissue, no overlap 및 Chromium 테스트 | 동시 claim 4건 중 1명, 동시 수락 202·200, 공동 카드 1장. 초기 초대에서 UTC 슬롯 고정. EN/KO·개별/전체 조합·비공개 교집합·철회 확인 | SYNTHETIC PASS | 출시 후보에서 브라우저 확인 |
| P5 체크인·만료 | 합성 HTTP·고정 시계 | 12-01 08:07–08:17 | `test:db`의 check-in, unpaid input 테스트 | 72h -1ms 거절, 경계부터 허용, 양쪽 응답 후 공동 결과. 미결제 입력 저장 0건, 14일 경계에서 읽기·쓰기 HTTP 410 | SYNTHETIC PASS | 운영 일정 검증은 출시 단계 |
| P5 일일 삭제·복구 | 합성 PG17·별도 복원 DB와 SQLite | 12-01 08:11–08:17 | `test:db`의 daily purge 테스트, `pg_dump`·`pg_restore` | 104개 삭제 대상, 잠금 중 상태 75, 재실행과 동시 실행 완료. 복원 DB 재삭제 후 0개, 재적용 추가 삭제 0개, 대조군 보존, 주문 USD 8.99와 이벤트 1개 보존 | SYNTHETIC PASS | 운영용 독립 기록 위치·보존 정책 확정 |
| 퍼널 | 합성 Chromium·서버리스 요청 어댑터 | 12-01 08:13–08:17 | `test:db`의 Chromium 테스트 | EN/KO 랜딩·샘플, Checkout HTTP 201, 원장 `pending`·`paid_at=null`. 무료 진단 전송 0건, 결제 시작 시 허용된 두 POST만 관찰 | SYNTHETIC PASS | 실제 호스팅과 코호트 검증은 출시 단계 |
| 선택형 AI | 합성 HTTP·PG17·제공자 fixture | 12-01 08:16–08:17 | `test:db`의 AI HTTP 테스트, `npm test`의 20개 평가 사례 | OFF에서 404, 명시 동의·구매 권한 필요. 동시 3요청 중 큐 1개. 비용 0에서 호출 0회. timeout 후 재시도. 저장 직전 합성 환불 시 결과 0건 | SYNTHETIC PASS | 실모델 벤치마크 및 실제 비용은 NOT RUN |
| 마이그레이션 | 일회용 PG17 | 12-01 08:14–08:15 | `a0b0d25` → 제품 `db:migrate` 두 번 | journal 2 → 5 → 5, 기존 합성 paid·899¢·USD·14일 권한 보존 | SYNTHETIC PASS | 운영 전 별도 승인 |
| 운영 삭제·복원, 공개 배포 및 실모델 | 운영 | 12-01 | 별도 출시 검증 | 운영 스케줄, 독립 기록 공유 저장소, 공개 호스팅, 실모델 지연·품질·비용의 실행 증거 없음 | NOT RUN | 출시 조건으로 추적 |

[제품 CI 실행 이력](https://github.com/seonghyeonist/unstandard/actions/workflows/b2c-product-ci.yml?branch=pivot%2Fb2c-v4-product-acceleration)과 Draft 본문에서 최종 체크아웃 SHA, job, 통과·실패·건너뜀 수를 확인한다.

## 재현

```sh
npm run check
npm ci --prefix apps/b2c
npm run check --prefix apps/b2c
B2C_PG_BIN=/absolute/postgres17/bin \
  B2C_PG_CLIENT_BIN=/absolute/postgres17-client/bin \
  B2C_BROWSER=/absolute/chromium \
  python3 apps/b2c/scripts/test-postgres.py
```

제품 CI는 제품 브랜치 push에만 실행되며 합성 자격 증명과 폐쇄형 PostgreSQL 17 서비스 컨테이너를 사용한다. 컨테이너 안의 PG17 클라이언트로 dump와 restore를 수행한다. 로컬에서는 `B2C_PG_CLIENT_BIN`을 설정해야 복원 테스트가 실행된다. 복원 DB의 관계 행과 주문 원장을 직접 검사한다. 브라우저와 컨테이너의 결제 공급자 값은 테스트 fixture다.

## 로컬 삭제와 복원 순서

1. 일회용 루프백 DB URI, `B2C_PURGE_CONFIRM=disposable-loopback`, 독립 디렉터리의 절대 파일 경로인 `B2C_RELATIONSHIP_DELETION_LOG`를 지정한다. 같은 DB 계보에서 같은 삭제 기록을 계속 사용한다. 이 파일을 PostgreSQL 백업에 포함시키거나 복원 시 과거 버전으로 되돌리지 않는다.
2. `node apps/b2c/scripts/purge-relationships.mts initialize`로 최초 한 번 생성한다. 일일 실행 명령은 `node apps/b2c/scripts/purge-relationships.mts purge`다. 각 배치는 주문 UUID만 독립 기록에 먼저 커밋하고, 그 뒤 PostgreSQL에서 관계 행과 작업 payload를 정리한다. 종료 코드 75는 대상이 남았다는 뜻이다. 잠금 해제 뒤 동일 파일로 재실행한다.
3. 백업을 별도 DB에 복원한 뒤 서비스 읽기를 열기 전에 복원 DB URI로 `node apps/b2c/scripts/purge-relationships.mts replay`를 실행한다. 독립 파일 누락 또는 손상은 실패로 처리한다. 재실행 결과 0건, 삭제 주문의 방 접근 불가, 유효 대조군과 정산 원장 보존을 확인한 뒤 서비스를 열 수 있다. 실제 운영에서는 금융 상태의 백업 이후 이벤트 대조도 필요하다.

합의 확정 후 철회는 해당 공동 방을 양측에 닫는다. 개인 카드는 유효한 구매자에게 계속 제공되며 공동 방과 초대 동작은 숨겨진다. 미확정 수락 철회는 revision을 올려 기존 투표를 무효화한다. 로컬 합성 AI는 `B2C_AI_ENABLED=true`, `B2C_AI_PROVIDER=synthetic`, `B2C_DB_FIXTURES=disposable-loopback`과 합성 비용 한도를 명시할 때만 활성화된다. 호스팅과 Production에서는 해당 합성 경로를 활성화할 수 없다.

## 롤백과 다음 실행

Draft의 제품 커밋을 되돌리고 호환 앱을 실행한다. 신규 PostgreSQL 마이그레이션은 없다. 백업에서 구버전 앱을 기동하더라도 독립 삭제 기록을 먼저 재적용한다. 이미 처리된 관계 정보를 롤백 대상으로 삼지 않는다.

다음 실행의 첫 동작은 Draft #101의 최종 SHA와 제품 CI 체크아웃 SHA를 다시 대조한 뒤, P6 출시 후보에서 운영 삭제 기록 저장소와 복원 전 검증을 어디에서 실행할지 확인하는 것이다.
