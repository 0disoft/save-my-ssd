# Firefox ChatGPT 종료 시 저장 누락 · v1.103.0

**정식 조정 보류.** Firefox ChatGPT는 진단만 제공하며 사이트 타이머를 변경하지 않는다. gecko-close-unresolved를 유지한다. 아래 결과는 Windows Firefox 162.0.2의 일회용 로컬 모의 문서에서 얻었다. 실계정 결과가 아니다.

## 재현 방법

npm run build 후 다음 명령을 각각 실행한다. .output/save-my-ssd-1.103.0-gecko-이름.json에 결과를 쓴 뒤 실패가 하나라도 있으면 종료 코드 1을 반환한다. 마지막 두 명령은 알려진 누락을 조사하는 명령이며 성공한 표본만 골라 승인에 쓰지 않는다.

| 명령 | 보고서 이름 | 시험 |
| --- | --- | --- |
| npm run review:gecko | lifecycle | 기존 두 서비스 18개 시나리오 |
| npm run review:gecko-close | close | 예약 중 0·80·240·320·440ms 추가 대기, 외부 닫기, put 반환·요청 성공·트랜잭션 완료 직후 각 3회 |
| npm run review:gecko-contention | contention | 340ms 추가 대기 후 일반 닫기, 같은 저장소 경합 중 닫기, 사이트 기본 타이머와 경합 중 닫기 각 3회 |

계측은 편집 탭을 연 읽기 탭의 performance.now() 하나를 사용한다. 대기 시간은 두 번째 입력 및 보류 확인 후부터이며 실제 시간은 trace의 input 기준이다. external-close는 BiDi 닫기 명령 직전의 표시다. pagehide는 문서 이탈 신호다. 실제 프로세스 파괴 시각은 측정하지 않는다.

optimizers/lifecycle.ts의 blur·beforeunload 등이 optimizers/scheduler.ts의 flush를 호출한다. 마지막 입력을 예약하고 콜백에 들어갔을 때 pending이 0인지 확인한다. 이어 put 반환, 요청 success, 트랜잭션 complete 또는 abort를 구분한다. observers/indexeddb.ts와 optimizers/confirmation.ts의 완료 판정을 바꾸지 않는다. 독립 탭 최초 조회, 새 탭 재개, 최소 3초 뒤 조회를 모두 비교한다. 완료 통지가 없어도 값이 남을 수 있다.

## 원본 패키지 교차 확인

각 버전의 원본 ZIP을 임시 설치하고 해당 소스의 관측기와 모의 어댑터를 루프백에만 주입했다. v1.76.0은 5bb89a9에서 관측기를 재생성하고 이번 계측 스크립트를 사용했다. 당시 보고서의 ZIP 해시와 일치한다. 당시 Firefox 162.0.1은 재시험하지 않았다.

- v1.76.0 SHA-256 64418ac907b97bc1a253c5bfdd5e1f09e7f32282092cb5fc14281d3c96186634
- v1.103.0 SHA-256 aefc6fa32d196f9395ffbddc8f07b2967dc32456e9ec19c078709e4bdc4b99ee

| 조건 | v1.76.0 | v1.103.0 |
| --- | --- | --- |
| 기존 시나리오 | 이번 비교에서 제외 | 18/18 통과 |
| 종료 경계 | 26/27 통과. 외부 닫기 1회 값 일치, 완료 통지 없음 | 25/27 통과. 440ms 대기 및 외부 닫기 각 1회 세 조회 모두 불일치 |
| 지연 저장, 경합 없음 | 3/3 통과 | 3/3 통과 |
| 지연 저장, 경합 있음 | 0/3 통과 | 0/3 통과 |
| 사이트 기본 250ms, 경합 있음 | 3/3 통과 | 3/3 통과 |

v1.103.0에서 440ms 대기 시 입력 후 458ms에 닫기를 호출하고 464ms에 예약 해제, 465ms에 put 반환, 485ms에 pagehide가 관측됐다. 외부 닫기에서는 각각 22·35·35·43ms였다. 두 경우 모두 요청 성공과 완료 통지가 없었고 재개 후에도 마지막 입력을 찾지 못했다.

경합 시험은 읽기 탭에서 같은 records 저장소의 readwrite 트랜잭션을 읽기 요청만으로 200ms 유지한다. 첫 회는 346ms에 경합과 닫기가 시작됐고 347ms에 put이 반환됐다. 355ms에 pagehide가 발생했고 546ms에 선행 트랜잭션이 끝났다. 기본 타이머에서는 251ms에 이미 완료됐다. **닫는 순간 콜백을 실행해도 대기 중인 쓰기의 완료를 보장할 수 없다.** 이 경로는 재현됐지만 과거 단발 누락의 실제 원인이 경합이었다는 증거는 없다.

## 승인 조건

Firefox IndexedDB 종료 자료는 close.trials와 close.transactionCompletes 및 close.reopenedMatches가 각각 일치하고 close.aborts가 0이어야 한다. 기존 첫 조회·지연 조회·복원·실패 검사와 동일 버전 서명 설치 검사도 통과해야 한다. 요청 성공만으로 완료를 추정하지 않는다. 동기 저장 경로의 승인은 승계하지 않는다.

사이트 소유 트랜잭션을 강제 커밋하거나 초안을 별도 저장하지 않는다. 안전한 수정 전후 대조, 독립 검토, 현재 서명본 및 실계정 증거가 없으므로 releaseReadiness의 Firefox 허용 범위를 늘리지 않는다. 단순 재시도로 이 사고를 해제할 수 없다.
