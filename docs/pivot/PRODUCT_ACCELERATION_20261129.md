> 2026-11-30 후속 상태와 실행 순서는 [P3 제품 인수인계](P3_PRODUCT_HANDOFF.md)를 참조한다. 아래 표는 11월 29일 당시의 검증 기록이다.

# UNSTANDARD B2C 제품 검증 · 2026-11-29 KST

기준은 P2 Draft PR #100의 `59bffdc054b65ec5626dad5b8255830f79d0f575`다. 제품은 후속 브랜치에서 검증한다. 실제 Polar Sandbox 결제·서명 웹훅·환불·권한 철회 E2E는 NOT RUN이며 이전 P2 재개 증거를 유지한다. 추가 지출은 USD $0이다.

| 범위 | 판정 | 확인한 동작과 남은 범위 |
|---|---|---|
| P3 개인 카드 | SYNTHETIC PASS | 합성 결제 원장에 묶인 구매자 입력, EN/KO 3개 톤, 72시간 안내, 360px 결과, 복사 UI. DB lease와 attempt fencing, 생성 중 환불, 만료, 중복 제출 확인. 정해진 입력은 구매 권한 확인 후 제출한다. |
| P4 초대와 공동 합의 | SYNTHETIC PASS | fragment 초대, 명시 동의, 재발급·동시 교환, 비공개 튜플, UTC 교집합, 동일 revision 이중 수락 및 철회. 슬롯은 서버가 향후 72시간 안의 6개 이하를 제안한다. 양측 제출 후 선택 집합을 봉인해 반복 재제출에 따른 노출을 제한한다. |
| P5 체크인 | SYNTHETIC PASS | 합의 시각 72시간 뒤 체크인. 양측 제출 전 공동 결과 비공개, 참여 종료 시 공동 접근 중단, 구매자 개인 결과 유지. |
| 개인정보 보존 | PARTIAL PASS | 14일 즉시 접근 차단, 로컬 관계 데이터 삭제와 원장 보존, 만료·환불·Origin·권한 회귀. 결제 전 개인 입력을 수집하지 않는다. 운영 daily purge 및 외부 삭제 기록 연계, 백업 복원 리허설은 남아 있다. |
| UX | SYNTHETIC PASS | 두 Chromium 컨텍스트에서 무료 진단 → 테스트 경계의 결제 확인 → 카드 → 초대 → 공동 후보 → 합의 → 체크인. 정적 진단은 상호작용 중 네트워크를 사용하지 않는다. |
| 선택형 AI | PARTIAL PASS | 기본 OFF 계약, 합성 Provider, Modal 어댑터, DB 권한·비용 예약·attempt 검증, 20개 EN/KO 사례와 CPU 평가 하네스. 사용자용 AI 신청·조회, 디스패처 연결, 실제 Qwen/BGE/Modal 검증은 NOT RUN. |
| 퍼널 | SYNTHETIC PASS | Node 경로의 landing, sample_view, checkout_open, solo_view, invite_claim, pair_submit, agreement, checkin을 익명 이벤트로 기록한다. paid는 주문 원장 paid_at만 사용한다. 정적 서버리스 랜딩의 계측 및 실제 사용 코호트 검증은 남아 있다. |
| Docker·원격 CI | BLOCKED / NOT RUN | 로컬 OCI 데몬의 소켓 권한 제한으로 Docker build/run은 차단됐다. 운영 의존성만 설치한 Node 런타임 smoke와 로컬 CI는 별도로 확인한다. 제품 브랜치에는 기존 P2 워크플로가 매치되지 않는다. |

## 재현

```sh
npm ci
npm run check
npm ci --prefix apps/b2c
npm run check --prefix apps/b2c
B2C_PG_BIN=/absolute/postgres17/bin B2C_BROWSER=/absolute/chromium python3 apps/b2c/scripts/test-postgres.py
B2C_BROWSER=/absolute/chromium python3 apps/b2c/tests/browser_check.py
B2C_BROWSER=/absolute/chromium node apps/b2c/scripts/test-checkout-observation-browser.mts
B2C_BROWSER=/absolute/chromium node apps/b2c/scripts/test-checkout-capture-browser.mts
```

PostgreSQL 스크립트는 임시 데이터베이스를 만든 뒤 migration journal을 두 번 재생하고 닫는다. `B2C_CARD_SCREENSHOT`과 `B2C_PAIR_SCREENSHOT`에 절대 경로를 주면 360px 시연 화면이 저장된다. 합성 권한은 테스트 파일의 주문·서명 fixture로만 준비한다. 브라우저 테스트는 실제 카드 입력이나 Polar 외부 트래픽을 발생시키지 않는다.

선택형 AI 벤치마크는 `node apps/b2c/scripts/benchmark-local-ai.mts <CPU adapter> <GGUF> <sha256> <model ID>`로 실행한다. 어댑터는 로컬 모델과 GPU 레이어 0을 사용하고 stdin/stdout의 v1 JSON 계약을 따른다. Qwen3-8B와 Qwen3-4B의 라이선스·CPU 메모리·warm/cold 측정 및 BGE-M3 CPU 실험은 모델 파일과 실제 실행 환경을 마련한 뒤 수행한다. 합성 어댑터 결과는 프롬프트 품질·비용·모델 응답시간으로 계산하지 않는다.

## 통합과 롤백

1. P2가 갱신되면 새 head와 마이그레이션 journal을 대조한다. 번호 충돌이 생기면 제품 변경의 additive SQL 및 Drizzle snapshot을 새 부모 위에서 다시 생성하고 빈 PostgreSQL과 P2 직후 PostgreSQL 양쪽에서 재생한다.
2. Draft를 P2 계보에 유지한 채 B2C 검사, PostgreSQL, Chromium, Docker와 양측 권한 회귀를 다시 검증한다. 실제 Sandbox 결제 E2E는 이전 P2 재개 조건과 별도로 추적한다.
3. Node 제품 런타임은 입력과 함께 해당 주문을 처리하고 6분 간격으로 남은 lease를 회수한다. 별도 워커가 필요한 서버리스 경로에서는 재수거 스케줄을 제공한 후 공개한다. 미제공 24시간 검토는 활성 이용기간의 구매만 집계한다.
4. 배포 전 구매 전 입력 없음, 14일 읽기 차단, 일일 삭제, 정산 원장 분리를 확인한다. 백업 복원은 격리 DB에서 시작하고 복원 시각 이후의 삭제 tombstone을 원본 정산 원장과 매핑해 재적용한 뒤 관계 읽기를 활성화한다. tombstone 저장소·복원 검증과 삭제 문구 확정은 상용 선행조건이다.
5. 현재 롤백은 Draft를 닫거나 제품 브랜치에서 커밋을 되돌리는 방식이다. 원격 DB 변경이 없으므로 이 실행에서 되돌릴 원격 데이터 변경은 없다. 향후 배포를 롤백할 때는 이전 앱을 먼저 복원하고 additive 테이블 삭제는 별도 검증 후 판단한다.
