# Mesh Judge Demo Harness

Use this branch as the presentation checklist for the current Mesh demo.

## Demo Path

1. Start the app:

   ```bash
   /Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
   ```

2. Open `http://localhost:4173`.
3. Click `Load Demo`.
4. Show `Workspace`:
   - Gemini extraction-backed meeting structure
   - decisions, owners, blockers, and visual map
5. Show `Search`:
   - click `Index Memory`
   - search `pricing blocker`
   - point out Pinecone-ready provider status and fallback status
6. Show `Live`:
   - start listening
   - say: `Decision: use live voice as the main input. Action item: Maya owns the demo script by Friday. Blocker: microphone permissions need testing.`
   - save the live meeting
   - play `Gemini Recap`

## Scorecard Mapping

| Category | Demo Proof |
| --- | --- |
| Problem Clarity | Meetings create scattered context; Mesh turns them into connected memory. |
| Execution | End-to-end transcript, live capture, structured notes, diagrams, search, and TTS. |
| Category Alignment | Multimodal notes and meeting intelligence, not a generic chatbot. |
| Sponsor Integration | Gemini extraction, Gemini TTS, Pinecone-ready memory and retrieval. |
| User Experience | Clear tabs, visible provider/fallback status, saveable live meetings. |
| Innovation | Meeting-native visual memory across transcripts, voice, diagrams, and search. |
| Presentation | 3-minute path with known demo phrases and recovery fallbacks. |

## Smoke Tests

Health:

```bash
curl -s http://localhost:4173/api/health
```

Gemini extraction:

```bash
curl -s http://localhost:4173/api/extract \
  -H 'Content-Type: application/json' \
  -d '{"title":"Judge Smoke Test","transcript":"Maya: Decision: ship beta because users asked. Leo: Action item: Maya owns launch memo by Friday."}'
```

Live logging:

```bash
curl -s http://localhost:4173/api/live/log \
  -H 'Content-Type: application/json' \
  -d '{"title":"Live Smoke","segments":[{"speaker":"Nicky","text":"Decision: live voice is the main input."},{"speaker":"Nicky","text":"Action item: Maya owns the demo script by Friday."}]}'
```

Memory search:

```bash
curl -s http://localhost:4173/api/memory/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"pricing blocker","entity_type":"all","topK":5}'
```
