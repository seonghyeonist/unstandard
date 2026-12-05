# UNSTANDARD B2C 인프라 비용 모델

2026-12-02 KST · USD · 기존 Neon 청구서와 구분한 예시

Lightsail 1GB 공개 IPv4 Linux 번들은 월 $7이다. 730시간으로 환산한 24시간분은 약 $0.23이다. 공식 Launch 단가를 적용한 Neon 0.25 CU 컴퓨트 두 개의 24시간 최대 상시 가동은 약 $1.27이다. 두 항목 합계 약 $1.50에 DB·복원 이력·전송·세금을 더한다. 가입 지역이나 계약 단가를 확인할 수 없었으므로 세금 포함 $3 충족 여부는 미확정이다. Cloudflare SQLite Durable Objects는 Free 한도 내 사용이 전제이며 실제 조직의 플랜과 사용량은 확인이 필요하다. [Lightsail](https://aws.amazon.com/lightsail/pricing/) · [Neon](https://neon.com/pricing) · [Cloudflare](https://developers.cloudflare.com/durable-objects/platform/pricing/)

장기 예시는 1GB DB, 1GB 변경 이력, Lightsail·Cloudflare 포함 전송량을 가정한다. 유료 Neon Launch 공시가 $0.106/CU-hour, $0.35/GB-month, 이력 $0.20/GB-month를 쓰며 세금, 초과 전송, 별도 유료 스냅샷, Polar 건당 수수료는 아래 합계에 포함하지 않는다. 기본 4 CU-hour와 MAU당 0.02 CU-hour, 결제 전환율 10%는 모델링용 가정이며 실측값이 아니다.

| MAU | 유료 주문 예시 | Neon CU-hour | 총액 세전 |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 4 | $7.97 |
| 10 | 1 | 4.2 | $8.00 |
| 50 | 5 | 5 | $8.08 |
| 100 | 10 | 6 | $8.19 |
| 500 | 50 | 14 | $9.03 |
| 1,000 | 100 | 24 | $10.09 |

20분마다 DB를 깨우는 기존 후보 추정치가 약 46 CU-hour라면 유료 Neon에서 그 유휴 트래픽의 컴퓨트 비용만 약 $4.88이다. 위 저비용 시나리오에는 DB를 깨우지 않는 liveness, 필요한 경우에만 readiness, 배치 유지보수, 복구 지연이 입증된 이벤트 기반 작업 실행이 필요하다. 해당 정책의 실측이 없어 월 $10을 약속할 수 없다. 계정의 시험 종료 자동 삭제, 고정 CU·수명, 보존 이력, 데이터 전송과 세금 산정이 완료될 때만 원격 리허설을 시작한다.
