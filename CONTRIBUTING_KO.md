# 다른 PC/다른 사람이 이어서 수정하기

## 1. 내려받기 (처음 한 번)

```bat
git clone https://github.com/junseoi328/BCI_LLM_RESEARCH_V2.git
cd BCI_LLM_RESEARCH_V2
python -m venv .venv
.venv\Scripts\activate
python -m pip install -r requirements.txt pytest
copy .env.example .env
npm ci
npx playwright install chromium
```

- `.env`는 로컬 전용입니다(gitignore). 키 없이 `MOCK_MODE=true`로 개발합니다. 실제 키는 올리지 마세요.
- 서버 실행: `python -m uvicorn app.main:app --reload` → http://127.0.0.1:8000/speller

## 2. 작업 흐름 (main 직접 수정 금지)

main에 push하면 CI와 Render 배포가 시작됩니다. 항상 브랜치 → PR로 합칩니다.

```bat
git switch main && git pull
git switch -c fix/짧은-이름
:: 수정 후
python -m pytest -q tests
npm test
git add -A && git commit -m "무엇을 왜 바꿨는지"
git push -u origin fix/짧은-이름
```

GitHub에서 PR을 열면 CI(`ci.yml`)가 pytest와 UI 테스트를 자동 실행합니다. 통과 후 합칩니다.

## 3. 작업 전 읽을 것

- `AGENTS.md`: 현재 구조와 규칙(최신 상태 문서). 릴리스마다 버전 문자열 4곳과 이 문서를 같이 갱신합니다.
- 자동 실험(v3.29): `app/static/benchmark.html`, `app/api/bench.py`, `tools/run_bench.cjs`.
  `benchmark.html`에는 한 줄짜리 코드 블록이 많습니다. 줄 중간에 `//` 주석을 넣지 마세요.

## 4. 비밀값 (저장소에 넣지 말 것)

| 이름 | 위치 |
|---|---|
| `OPENAI_API_KEY`, `DATABASE_URL`, `EXPERIMENT_ADMIN_TOKEN` | Render 환경변수 |
| `EXPERIMENT_ADMIN_TOKEN` | GitHub Secrets (원격 자동 실험용) |

실험 데이터는 참가자 ID만 쓰고(익명), 환자 정보는 저장하지 않습니다. 정답 문장은 LLM/스펠러로 보내지 않습니다.
