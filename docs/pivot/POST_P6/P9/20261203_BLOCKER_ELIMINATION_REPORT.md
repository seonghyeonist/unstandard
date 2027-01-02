# UNSTANDARD B2C 출시 차단 항목 검증 · 2026-12-03 KST

기준은 Draft PR #102의 기존 HEAD `03ad0ccea0e9eb7450a94d5e6c518e03c14298a3`와 base `36ab0449aae5ab15984d3eda302a4b533cdc0888`다. 기존 [제품 CI](https://github.com/seonghyeonist/unstandard/actions/runs/46828776793/job/143280358425)는 성공했다. 이 문서를 포함한 커밋의 CI는 동일 PR의 해당 커밋 검사에서 판정한다.

## 출시 판정

| 항목 | 상태 | 증거 또는 재개 조건 |
|---|---|---|
| 복원 쓰기 결합 | PARTIAL PASS | 동일 PostgreSQL 세션 안에서 대상과 체크포인트를 확인하고 삭제 이력 재생 실행. 로컬 PG17 통합 테스트. 실제 Neon TLS와 외부 원장 조합은 미실행. |
| 작성자 차단 | PARTIAL PASS | PG17에서 실효 CONNECT, 기존 세션, 경합, 권한 없는 재접속, 승인 상실 후 롤백 검증. 호스팅 인입 차단과 Neon ACL 프로비저닝 및 관리자 권한 통제는 운영 리허설에서 확인 필요. |
| 자동 정리 | PARTIAL PASS | Lightsail의 계정, ARN, 고유 이름, 소유권과 만료 태그, 잔존 여부 확인 코드와 합성 테스트. 호스트와 독립적인 실행 위치에 TTL 예약 및 최소 권한 적용은 미완료. |
| 원격 복원 | NOT RUN | 원격 승인, 독립 영수증, 비용 및 TTL 확인 이후에만 실행. 원격 RTO/RPO 미측정. |
| Render 제품 후보 | PARTIAL PASS | 제품 전용 구성과 별도 산정. 기존 free 서비스는 P2 SHA `0a935d1`의 live 배포 1개. 별도 신규 서비스 확인 안 됨. 기존 P2 외부 GET은 이번에 타임아웃. |
| 결제 | VERIFIED PASS · 과거 Sandbox | [11월 30일 PR #100](https://github.com/seonghyeonist/unstandard/pull/100)과 [기존 공급자 실행](https://github.com/seonghyeonist/unstandard/actions/runs/46344806399/job/141605000198). 세금 포함 USD 9.79의 동일 주문 결제 및 환불, 서명 이벤트와 두 세션 철회. 이번 결제 코드 수정 및 신규 거래 없음. |
| Technical RC | PARTIAL PASS | 실제 격리 Neon·외부 원장의 원격 복원 및 쓰기 권한 차단 검증이 남음. |
| Operational RC | BLOCKED | 원격 인입·영속 원장·자동 정리·RTO/RPO·계정별 청구 검증이 남음. |
| Public Launch | NOT RUN | 공개 출시 위임 범위 밖. |

## 외부 계정 및 배포

Lightsail 콘솔은 Site Unavailable을 표시했다. 실행기에 AWS CLI, 프로파일과 승인된 AWS 환경변수가 없었다. AWS의 지역 API에는 HTTPS 응답이 왔으나 계정 인증과 STS 호출을 완료할 자격증명이 없었다. Cloudflare API는 HTTPS 응답을 반환했고 브라우저는 로그인 화면으로 이동했다. 인증된 세션 또는 Wrangler/API 토큰을 확인할 수 없었다. SQLite-backed Durable Objects 자체는 [Workers Free에서 지원](https://developers.cloudflare.com/durable-objects/)한다. Neon API 목록에서 P2·감사·Alpha 프로젝트를 확인했다. 이들을 리허설 대체 대상으로 사용하지 않았다.

기존 PR HEAD는 실제 Vercel Alpha 프로젝트의 Preview를 생성했고, recovery 브랜치의 Preview가 총 두 개였다. 루트 및 B2C Vercel 설정에서 recovery 브랜치 자동 배포를 명시적으로 끈다. GitHub 제품 CI는 해당 브랜치 push에서만 제품 검사를 실행하며 기존 Render 배포 워크플로는 P2 브랜치에만 연결되어 있다.

새 Render 후보는 `apps/b2c/ops/render.recovery-preview.yaml`에 있다. 기존 제품 Dockerfile, GET liveness 및 인증된 readiness를 사용한다. 별도 환경 키와 보호된 인입, 격리 대상, 배포 트리거 OFF, AI OFF가 기본이다. 주기 점검은 30분으로 두고 이벤트에 의한 즉시 처리는 유지한다. Render Free가 절전 또는 재시작하면 내장 타이머에 삭제 SLA를 의존할 수 없다. [Render Free](https://render.com/docs/free)는 비영속, [Render Cron](https://render.com/docs/cronjobs)은 디스크 연결 불가다. 내장 카드 재시도와 관계 삭제 스케줄러는 별개다. 외부 영수증과 결합한 유지보수 실행기가 배포될 때까지 제품 웹 후보와 삭제 실행기는 별도로 판단한다.

## 비용과 정리

- 공개 요금 예시. Neon Launch에서 0.25 CU를 원본과 복원 대상 각각 24시간 사용할 때 합계 12 CU-hour × $0.106 = **$1.272**. Lightsail $5급 $0.0067/h × 24h = **$0.1608**. 이 소계 $1.4328에 저장, 이력, 전송, 계정별 청구 및 세금을 추가해야 한다. 계정 청구 명세와 이전 리허설 누적 사용액은 확인되지 않았다. [Neon 공개 요금](https://neon.com/blog/major-compute-price-reduction-on-neon) · [Lightsail 청구 안내](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-frequently-asked-questions-faq-billing-and-account-management.html)
- 신규 리허설 자원 0, 생성 요청 0, 신규 유료 실행 $0. 이 실행이 만든 원격 자원 잔존 0. 전체 계정 청구 내역은 미검증. Lightsail은 종료 상태에서도 청구되므로 독립 실행기가 삭제 후 재조회해야 한다.
- 장기 공개 요금 기준 Render Starter $7와 Neon Launch 최소 월 $5를 합하면 **월 $12부터**다. Lightsail $5와 Neon Launch 최소 $5의 조합은 세전 **월 $10부터**다. 512MB 호스트의 실제 수용 여부와 Neon 사용량은 미측정. 기존 Neon 지출을 제외한 호스팅 증액과 서비스 전체 비용을 따로 계산한다. [Render 요금](https://render.com/pricing) · [Lightsail 요금](https://aws.amazon.com/lightsail/pricing/)
- PostgreSQL을 호출하지 않는 GET liveness를 사용한다. readiness는 인증 후 DB를 확인한다. 5분 suspend 설정에서 6분마다 쿼리하면 최악의 단순 모델에서 유휴 시간 대부분을 깨울 수 있다. 30분으로 늘리면 타이머 자체의 깨움이 하루 48회로 줄어든다. 삭제 처리의 스케줄 및 재시작 증거는 별도 필요하다. AI 비용 제외.

## 재개 조건

1. [복원 세션 실행 명세](../P7-A/20261203_WRITE_SESSION_AND_QUARANTINE.md)를 기준으로 새 Neon 격리 대상과 독립 원장에 별도 관리 및 실행 역할을 적용한다. 기존 적용 대상의 권한을 손대지 않는다.
2. 실제 계정에서 과금과 누적 승인 잔액, 독립 정리 실행기와 소유권 제한을 검증한다. 생성 직후의 인벤토리 저장 실패도 감시하고, 독립 삭제 후 API 재조회 결과를 남긴다. GitHub Actions는 격리 실행에 쓸 수 있으나 예약 워크플로는 기본 브랜치에서만 실행되며 임시 디스크와 만료 아티팩트는 독립 운영 원장이 아니다.
3. 104개 이상을 PITR로 복원해 복원 직후 존재와 재생 후 잔존 0, 반복 변경 0, 대조군·정산 보존을 검증한다. 잘못된 영수증·동시 작업·중간 단절을 확인하고, 검증 성공 후에만 접근을 복구한다. 일반 데이터 유실과 삭제 데이터 재출현 관점의 RPO를 따로 측정한다.
4. 보호된 HTTPS 제품 후보의 이미지 digest를 고정하고 재시작, 외부 영수증, 스케줄러와 롤백 가능한 이전 제품 이미지를 확인한다. 운영 RC에 필요한 공급자 증거를 같은 실행 SHA에 연결한다.
