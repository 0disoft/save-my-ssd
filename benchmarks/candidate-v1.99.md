# 1.99 비공개 Chrome 후보 검토

2026-12-29 · Windows · [실행 절차](../RELEASE.md#v199-chrome-비공개-후보와-정식-검토)

기존 정책을 유지한 채 빌드 진입점과 정책 렌더링을 분리했다. 같은 1.99.0 소스에서 분리 전후 ZIP 내부 경로와 내용을 정렬하고 고정 시각으로 다시 압축해 SHA-256이 동일함을 확인했다.

| 패키지 | 정규화 SHA-256 |
| --- | --- |
| Chrome | `dd599da2b90d8a587fea5d119c20b3df727c0026a2da27ddec0c5aebdc39d834` |
| Firefox | `ee2882c82bcb0c5075bb296031becec8f83f2133e9f41f5d268938b54f216df9` |
| Draft Preview | `797884ff92ca4d49d4910aec222d12dc6ba75a4e8281bad0f51e1347cbf8229c` |

scripts/engine.mjs와 scripts/policies.mjs가 지문에 포함되어 기존 Preview 서명 8개의 빌드 지문만 다시 검토했다. 서명, 유효기간, Preview 상태와 런타임 규칙은 유지했다. [기존 사이트 관측](gemini-ego-2026-12-21.md)은 이번 실계정 검증 근거가 아니다.

## 모의 설치 결과

- ChatGPT 단일 교체 후보 `492522d5f056cf58974e3238d0ed5616c2112286b6406a83db2faabf47689e6e`
- Gemini 단일 교체 후보 `df7ab6da35a65b717250223851d12853a00f066b5dc7d4144fe4e1279ff71c57`

각각 임시 폴더 재빌드와 일치했다. 임시 Chromium에서 모의 호스트 권한을 추가한 뒤 신규 승인 키, 세 입력 패턴, 철회와 원래 저장 동작 복원을 확인했다. 두 사이트 모두 실제 계정 전환·전송 시험을 수행하지 않았다. 각 사이트의 네 서명 모두 실측이 필요하다. 위 해시는 게시 승인이 아니다.
