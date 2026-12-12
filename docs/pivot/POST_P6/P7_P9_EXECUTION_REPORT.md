# UNSTANDARD B2C P7–P9 실행 보고서

2026-12-02 KST

## 검증 범위와 판정

| 항목 | 상태 | 증거 |
| --- | --- | --- |
| 이전 제품 후보 | VERIFIED PASS | Draft PR #101의 HEAD `36ab0449aae5ab15984d3eda302a4b533cdc0888`. [제품 CI](https://github.com/seonghyeonist/unstandard/actions/runs/46801311790/job/143188143542)의 PG17, 360px Chromium, Docker, 보호된 loopback TLS, Compose 단계 성공을 확인했다. |
| 복원 상태 전이 | VERIFIED PASS · 로컬 | 현재 브랜치는 체크포인트 세대·해시에 묶인 단계 순서와 조기 해제 차단을 추가한다. 경쟁 전이에서 한 요청만 성공하고, 중단된 실행은 격리 상태에서도 잠금을 유지한다. |
| 독립 원장 | PARTIAL PASS | AES-GCM 봉투와 단일 세대 헤드는 기존 구현에 있다. 동일 건수에서 다른 해시를 거부한다. 원장 누적성을 보여주는 독립 영수증의 운용, 더 큰 건수에서의 항목 누락 탐지, 실제 Cloudflare 배포는 남아 있다. |
| 원격 대상 식별 | PARTIAL PASS | 기존 PG17 테스트는 새 대상 ID, 권한 제한, 원본과 복제 대상 구별을 검증한다. Neon 제어 영역에서 조직·프로젝트·브랜치·엔드포인트를 연결하고 검증을 쓰기 세션에 결합하는 원격 실행기는 미완료다. |
| 원격 리허설 | BLOCKED | Lightsail 콘솔 접근 불가. Cloudflare 대시보드는 로그인 필요. 계정별 요금, 무료 플랜, 독립 TTL 정리 및 격리 DB를 확정하지 못했다. 원격 스케줄러, 과거 복원점, 104개 재삭제, RTO/RPO는 미실행. |
| 결제 | 과거 Sandbox VERIFIED PASS | [PR #100](https://github.com/seonghyeonist/unstandard/pull/100)은 같은 주문의 결제, 서명 웹훅, 세금 포함 전액 환불, 원래 세션과 복구 세션 접근 철회 기록을 보유한다. 이번 실행은 합성 상태를 사용했다. |
| AI | OFF | 과거 4B와 8B에 의미적 오류가 있고 8B에는 20초 기본 제한에 대한 지연 위험이 있다. 1GB 호스트 추론과 운영 활성화는 미실행. [AI 평가](P10/STATUS.md) |

## 복원 운영 절차

1. 승인된 별도 Neon PG17 프로젝트에서 새 복원 대상과 제한 역할을 생성한다. 공급자 메타데이터와 DB 내부 마커, 서비스·이미지 SHA, 독립 체크포인트 영수증을 대조한다. 런타임, 마이그레이션, 유지보수, 복원, 읽기 전용 검증 자격을 분리한다. 보호된 P2와 Alpha 자원은 대상에서 제외한다.
2. 인입을 닫고 스케줄러, 앱, 마이그레이션 및 기타 작성자의 접근을 차단한다. 복원 잠금 획득 후 같은 체크포인트 세대·해시로 단계마다 조건부 전이를 기록한다. 실제 DB 복원 및 재생이 같은 작업의 쓰기 권한으로만 수행되는지 확인한다.
3. 삭제 대상 104개 이상, 정상 대조군, 정산 원장을 갖춘 백업에서 삭제 전 상태를 복원한다. 독립 원장으로 재삭제하여 잔존 0, 정상 대조군 및 정산 원장 보존, 반복 재생 변경 0을 검증한다. 이전 실행자가 중단됐는지 확인한 뒤 잠금을 해제한다. 실패 시 격리 상태와 닫힌 인입을 유지한다.
4. 프로세스 중단, 중복 실행, 체크포인트 변화, 연결 장애를 합성 대상으로 재검증한다. 서비스 차단부터 검증 후 복귀까지 RTO를 측정하고 승인된 백업과 체크포인트 사이의 손실 범위를 RPO로 기록한다. [대상·원장 절차](P7-A/RUNBOOK.md) · [보호 원격 리허설](P9/RUNBOOK.md) · [권한 및 전이 프로토콜](../../../apps/b2c/ops/recovery/README.md)

## Vercel → Render 이전

연결된 Vercel 목록에서는 Alpha `unstandard-m9qj`가 확인됐다. Render의 `unstandard-b2c-p2`는 Free Docker 서비스이며 P2 브랜치, 자동 배포와 PR Preview OFF, 배포 SHA `0a935d1d2b290bb6bef699172b5c4114b8b3063a`이다. 외부 GET `/healthz`가 204와 동일한 리비전 헤더를 반환했다. HEAD는 401이었다. 운영 헬스체크의 성공 판정에는 현재 서버가 지원하는 GET을 사용한다. 제품 후보의 원격 배포나 전환은 확인되지 않았다. [Render 배포 이력](https://dashboard.render.com/web/srv-dc34i43rjlhs73eo21bg)

현재 리허설 코드에서 스케줄러가 읽고 쓰는 삭제 원장은 영속 경로가 필요하다. Render Free에 영속 디스크를 붙일 수 없으며 Render Cron도 영속 디스크를 마운트할 수 없다. 따라서 기존 서비스 설정 변경으로 이전을 완료할 수 없다. Lightsail에 앱과 스케줄러를 함께 두거나, 별도 승인된 Render 웹 서비스와 내구성 있는 외부 원장으로 스케줄러 경로를 검증해야 한다. 제품은 전용 대상에서 자동 배포 OFF, 보호된 HTTPS, 새 Neon 대상, AI OFF로 시작하고 이미지 digest와 GET liveness, 인증된 readiness, 작업 재시작, 삭제와 복원을 확인한 뒤 전환한다. 이전 서비스와 DNS를 보호하고 증거가 부족하면 대상의 인입을 닫는다. [Render Free](https://render.com/docs/free) · [Render Cron](https://render.com/docs/cronjobs)

## 비용과 정리

이번 작업이 생성한 유료 자원, 외부 배포, 고객 데이터 변경, 결제 및 환불은 0건이다. 이번 작업에서 발생한 추가 인프라 지출은 USD 0이며 공급자 청구서는 조회하지 않았다. 원격 실행용 Neon, Lightsail, Cloudflare 자원은 생성하지 않았다. [기존 검토안](P7-B/BUDGET_10USD.md)과 [유료 Neon 시나리오](INFRASTRUCTURE_COST_MODEL.md)를 함께 사용한다.

| 출시 게이트 | 상태 | 완료 조건 |
| --- | --- | --- |
| Technical RC | PARTIAL PASS | 신규 SHA 제품 회귀와 보호된 원격 복원·재삭제·격리 검증 |
| Operational RC | BLOCKED | 계정 단가, 강제 정리, 스케줄러·알림, 복원 시간과 운영비 실측 |
| Public Launch | NO-GO | Technical·Operational RC, 운영 결제·약관·개인정보 문서 검증, 별도 출시 승인 |

다음 실행은 이미 승인된 24시간·세금 포함 USD 3 한도 안에서 Lightsail·Cloudflare 계정 접근과 Neon 실효 요금부터 확인한다. 독립 정리와 원장 영수증을 확보한 뒤에만 자원을 만든다. 위 실행 순서와 기계 판독 증거를 같은 커밋에 연결한다.
