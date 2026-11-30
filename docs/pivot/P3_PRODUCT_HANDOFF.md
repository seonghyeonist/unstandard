# UNSTANDARD B2C 제품 통합 및 후속 인수인계

## 기준과 승인 범위

- [P2 Draft #100](https://github.com/seonghyeonist/unstandard/pull/100)의 완료 기준은 2026-11-30 실제 Polar Sandbox 거래 1건의 결제, 서명 웹훅, 원장, 접근, 전액 환불, 철회, 정리다. 실행 SHA `7141b09c4704e287524511365b69c7b75575f20c`, P2 증거 기준 `a0b0d25d5b58139c201381206ad8fc48b2d92b78`. [E2E 근거](P2_SANDBOX_E2E_20261130.md)
- [제품 Draft #101](https://github.com/seonghyeonist/unstandard/pull/101)은 `pivot/b2c-v4-product-acceleration`에서 검토한다. 실행자는 Draft의 현재 head와 P2 base를 확인한다. 제품 통합에는 P2 증거 기준을 부모로 포함하고 journal `0000`–`0004`를 보존한다.
- 제품 CI는 공개 저장소의 표준 GitHub 호스팅 러너, PG17 서비스 컨테이너, 폐쇄형 합성 결제 fixture와 Chromium을 사용한다. 제품 브랜치 푸시에만 실행되며 Secrets, 외부 결제 요청, 환경 승인, 배포를 사용하지 않는다. 런타임 컨테이너 테스트의 공급자 설정값은 fixture다.
- 출시 권한은 현재 Draft 검증과 다르다. 새 결제·환불·배포·고객 데이터·원격 마이그레이션·유료 모델 호출은 각 작업의 승인 범위에 맞춰 진행한다. 제품 CI 결과는 [제품 브랜치 실행 이력](https://github.com/seonghyeonist/unstandard/actions/workflows/b2c-product-ci.yml?branch=pivot%2Fb2c-v4-product-acceleration)에서 현재 head SHA와 대조한다.

## 착수 순서와 완료 판정

| 작업 | 현재 기준 | 완료 증거 |
|---|---|---|
| P3 개인 카드 출시 준비 | 360px 흐름, EN/KO, 생성 lease, 재요청, 환불·만료 접근 회귀는 합성 통과 | 격리한 목표 앱 환경에서 결제 확인부터 생성·열람까지 한 번 재현. 앱 재시작 뒤 stale lease 회수, 환불·만료 즉시 읽기 차단, 중복 생성 0건. P2의 실제 Sandbox 테스트는 P3 카드 생성 검증으로 간주하지 않는다. |
| P4 초대·양측 합의 | 두 브라우저, 일회성 교환, 비공개 교집합, 동일 revision 채택·철회 합성 통과 | 동일 head의 두 세션으로 초대 재발급, 수락 동시성, 철회, 무관 세션 권한과 TZ/DST 회귀를 확인한다. |
| P5 체크인·보존 | 합성 체크인과 로컬 purge, 14일 접근 제한 확인 | 격리 환경에서 일일 관계 데이터 삭제·재실행·복원 후 삭제 기록 재적용을 검증하고 정산 원장 보존을 확인한다. 운영 스케줄은 격리 검증 이후 결정한다. |
| 선택형 AI | 기본 OFF, 합성 Provider·비용 예약·권한 회귀 | 신청·조회·디스패처의 E2E 및 비용상한 실패 폐쇄를 합성 환경에서 먼저 검증한다. 실제 모델의 CPU 성능과 비용은 별도 기록한다. |
| 퍼널 | Node 이벤트와 결제 원장 집계 합성 통과 | 정적 서버리스 랜딩과 실제 사용 코호트를 분리 검증한다. 결제 성공은 앱 원장 `paid_at`으로 계산한다. |

우선 착수점은 P3의 **목표 격리 환경에서 카드 생성 작업 복구를 검증하는 일**이다. 시작 전 #101 head의 제품 CI를 읽고 제품 계약은 `PRODUCT_ACCELERATION_20261129.md`의 재현 명령과 상태표를 사용한다. 환경별 워커 수거 방식과 개인정보 처리 경계에 변경이 필요하면 브랜치와 변경 증거를 분리한다. 실제 Sandbox 결제를 새로 열 필요가 있는 검증은 독립된 승인과 계획으로 분리한다.

## 재현과 롤백

```sh
npm ci --prefix apps/b2c
npm run check --prefix apps/b2c
B2C_PG_BIN=/absolute/postgres17/bin B2C_BROWSER=/absolute/chromium \
  python3 apps/b2c/scripts/test-postgres.py
docker build -t b2c-product-review apps/b2c
```

격리 업그레이드 기준은 P2 직후 DB에 합성 paid 주문 한 건을 심은 뒤 제품 migration을 적용하고 다시 실행하는 것이다. 종료 시 Drizzle journal 5건, 기존 주문의 상태와 금액 보존, 중복 적용 없음이 필요하다. 이 전환은 2026-11-30 로컬 PG17에서 통과했다.

현재 변경은 Draft 브랜치와 CI에 한정된다. 수정이 필요하면 원격 제품 브랜치에서 후속 커밋을 작성하고 정확한 새 SHA로 CI를 다시 판정한다. 스키마 변경이 들어가는 향후 배포의 롤백은 먼저 호환 앱을 복원하고 운영 관계 데이터의 복구·삭제 절차를 별도로 검증한다.
