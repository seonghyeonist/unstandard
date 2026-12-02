# UNSTANDARD B2C P6 출시 후보와 복원 절차

기준일 2026-12-01 KST. 제품 [Draft #101](https://github.com/seonghyeonist/unstandard/pull/101)의 P4·P5 기준은 `fe4977c4f6d81cc90d79077db5797660ecdf5223`다. [P4·P5 실행 기록](P4_P5_VALIDATION_20261201.md)과 [P2 거래 증거](P2_SANDBOX_E2E_20261130.md)를 함께 본다.

## 배포 판단

| 점검 대상 | 관찰 | 판정 |
|---|---|---|
| 제품 후보 | 제품 CI에서 일회용 Docker 뒤 루프백 TLS를 구동한다. 건강 상태의 SHA, 인증 유무별 여섯 화면, 한국어 샘플의 CSP, 개인 카드의 세션 요구, 선택형 AI OFF, 테스트 결제 경로 부재를 증명한다. 체크아웃 및 관계 흐름은 같은 SHA의 합성 CI에서 다룬다. | 격리 후보 검증 |
| Render | 기존 `unstandard-b2c-p2`는 P2 브랜치의 무료 서비스다. 자동 배포와 PR Preview가 OFF이고 배포 기록의 live SHA는 `0a935d1`이다. 무료 웹 서비스는 영구 디스크를 제공하지 않으며 Render Cron도 디스크를 마운트할 수 없다. | 운영 삭제 기록의 보관처가 확보되기 전 출시 보류 |
| Vercel | 연결 계정에서 확인한 UNSTANDARD 프로젝트는 Alpha `unstandard-m9qj`다. 제품 브랜치는 배포 비활성 상태다. | 분리된 B2C 호스팅과 보호 정책 확인 필요 |
| Neon | 조회한 P2 프로젝트는 PG17, restore window 21,600초다. 별도 사업 운영 DB와 삭제 기록 저장소의 승인·복원 검증이 남았다. | P2 메타데이터만 검증 |

Render [무료 플랜](https://render.com/docs/free) · [Cron 제한](https://render.com/docs/cronjobs) · [영구 디스크 제한](https://render.com/docs/disks) · [기존 P2 서비스](https://dashboard.render.com/web/srv-dc34i43rjlhs73eo21bg). Vercel [배포 보호](https://vercel.com/docs/deployment-protection) · [Hobby 사용 범위](https://vercel.com/docs/plans/hobby).

## 삭제 기록과 스케줄

삭제 대상 PostgreSQL과 독립된 영속 저장소에 SQLite 기록을 둔다. 디렉터리 권한은 0700, 파일은 0600이며 기록에는 삭제된 주문 UUID와 계보 식별자만 필요하다. 운영 설계는 한 대의 유지보수 실행기와 독립 기록 저장소를 사용한다. PG 복원 시 이 저장소의 현재 버전을 계속 사용하며, 동일 주문 저장소를 여러 실행기가 각자 다른 파일로 처리하면 안 된다. 백업의 최대 복원 가능 기간과 삭제 기록 보존 기간, 접근권한, 별도 복제·복구 방법이 운영 승인의 선행 조건이다. P2 프로젝트의 6시간은 운영 보존 기간의 근거로 사용하지 않는다.

저장소에 있는 작업은 일회용 루프백 PG17에서 실행한다. 운영 자원과 정책이 정해진 뒤 원격 실행용 DB 역할과 확인 절차를 별도로 검증한다.

| 작업 | 명령 또는 성공 기준 |
|---|---|
| 최초 생성 | `B2C_PURGE_CONFIRM=disposable-loopback`, 일회용 `B2C_DATABASE_URL`, 절대 `B2C_RELATIONSHIP_DELETION_LOG` 경로 및 외부에 기록된 `B2C_RELATIONSHIP_LINEAGE` UUID를 지정하고 `node scripts/purge-relationships.mts initialize`를 한 번 실행한다. 기존 파일은 덮어쓰지 않는다. |
| 일정과 재시도 | 앱 디렉터리에서 `TZ=UTC supercronic ops/relationship-maintenance.crontab`. 매일 02:15 UTC, 11:15 KST에 실행한다. 종료 코드 75는 기본 60초 간격으로 최대 세 번 시도한다. 마지막 실패나 다른 오류는 외부 감시로 전달한다. 성공 시 출력되는 삭제 기록의 건수와 체크포인트 해시는 복구 환경에서 덮어쓸 수 없는 감시 저장소에 남긴다. 마지막 성공 시각과 미처리 여부에 경보를 연결한다. |
| 백업 복원 | 서비스 입구와 모든 쓰기 작업을 정지하고 원본 계보의 현재 기록에서 `checkpoint`를 실행한다. 자체 보관한 해시를 복원 환경의 `B2C_RELATIONSHIP_CHECKPOINT`에 넣는다. 별도 DB에 백업을 복원한 뒤 `verify`로 되살아난 주문 수를 읽고 `replay`로 제거한 뒤 `verify`를 다시 실행한다. 계보·해시 불일치, 누락, 손상은 실패한다. 복원 환경의 파일에서 계산한 해시를 승인 값으로 삼으면 이전 버전의 기록을 탐지할 수 없다. |
| 서비스 재개 | `verify`의 `remaining=0`, 두 번째 `replay`의 추가 삭제 0건, 유효한 대조군과 정산 원장 보존을 증명한다. 백업 시각 이후의 결제·환불·분쟁을 대조하고 대상 SHA의 보호 HTTPS를 확인한다. |
| 롤백 | 접근 차단을 유지한 채 호환 앱을 복구한다. DB를 다시 복원할 때마다 최신 독립 기록을 재적용하고 검증한다. |

기존 무계보 SQLite 기록은 로컬 호환을 위해 유지된다. 계보 검증이 필요한 환경에는 독립 파일과 정확한 매핑을 먼저 확정한다. 빈 신규 파일로 기존 삭제 이력을 대체하지 않는다.

## 로컬 모델 측정

가중치와 실행기는 작업 디렉터리에만 둔다. CPU 실행만 사용한다. Qwen 쪽은 동일 EN/KO 합성 20건, JSON schema, temperature 0, 4 threads로 비교한다. 기본 프로필은 최대 생성 240 tokens이며 `B2C_BENCH_PROFILE=concise`는 필드당 한 문장과 132 tokens로 제한한다. 재접촉 경계가 있는 4건은 모델 호출 전에 제외한다. BGE-M3는 제3자 GGUF Q8_0 파일의 dense CLS 출력을 길이 100·500·1500자, 배치 1·8로 점검한다. 모델 해시와 실행기 빌드, 유효 출력 수, P50·P95, 메모리, 한계를 Draft 결과에 기록한다.

```sh
B2C_BENCH_THREADS=4 B2C_BENCH_REPEATS=3 node apps/b2c/scripts/benchmark-qwen-cpu.mts \
  /absolute/llama-server /absolute/qwen.gguf <sha256> Qwen3-4B-Q4_K_M
python3 apps/b2c/scripts/benchmark-bge-cpu.py \
  /absolute/llama-server /absolute/bge.gguf <sha256>
```

정적 JSON 검증만으로 문구 품질을 판정하지 않는다. 합성 검토에서 문구의 사실 충실도·경계 존중·언어·유용성을 본다. 타깃 서버나 Modal의 지연·비용, 사용자 효과는 별도 검증 항목이다. 실제 AI 기능의 기본값은 OFF다.

[Qwen 배포 아티팩트](https://github.com/QwenLM/Qwen3/blob/main/docs/source/run_locally/llama.cpp.md) · [BGE-M3 실험 파일](https://huggingface.co/gpustack/bge-m3-GGUF/tree/2d48f1737679ad900d5c26c5aad5410e9c70fdca) · [llama.cpp CPU 빌드](https://github.com/ggml-org/llama.cpp/releases/tag/b12887) · [Supercronic v0.2.52](https://github.com/aptible/supercronic/releases/tag/v0.2.52)
