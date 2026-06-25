# mesh

Mesh is a visual meeting intelligence MVP inspired by the Context Map research report.

It turns pasted or uploaded meeting transcripts into:

- concise summaries
- decisions
- action items
- people, projects, topics, questions, and blockers
- an auto-selected diagram
- a connected context graph across meetings
- Pinecone-ready memory search with reliable local fallback

The current build is intentionally dependency-free so it runs in this repo without package installation. The product seams mirror the intended production stack:

- Gemini structured extraction -> `POST /api/extract` with local heuristic fallback
- Gemini TTS/live logging -> `POST /api/tts` and `POST /api/live/log` with browser speech fallback
- tldraw renderer -> SVG board renderer
- Pinecone memory -> `server.js` memory API with browser/server local fallback
- Prisma/SQLite canonical store -> localStorage meeting store

## Run

No install step is required.

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

Then open:

```text
http://localhost:4173
```

You can also open `index.html` directly in a browser.

## Integration Setup

The app works without credentials. When `GEMINI_API_KEY` is missing or the Gemini request fails, `POST /api/extract` returns the same normalized meeting shape using the built-in heuristic extractor. When Pinecone or Gemini embedding credentials are absent, `/api/memory/index` and `/api/memory/search` return the same response shape using local fallback retrieval.

To enable Gemini structured extraction and Pinecone vector search:

```bash
cp .env.example .env
# Edit .env and set the keys you have.
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

The server loads `.env` directly, then uses native `fetch`, the Gemini `generateContent` REST endpoint, and structured JSON response instructions. No Gemini SDK or package install is needed.

For Pinecone vector search, fill in:

```bash
PINECONE_API_KEY=...
PINECONE_INDEX_NAME=...
PINECONE_HOST=...
GEMINI_API_KEY=...
GEMINI_EMBEDDING_DIMENSIONS=768
```

`PINECONE_HOST` is optional. If it is omitted, Mesh uses the Pinecone control-plane API to look up the host for `PINECONE_INDEX_NAME`. Gemini embeddings use `gemini-embedding-001` and native `fetch`; no npm packages are required. Set `GEMINI_EMBEDDING_DIMENSIONS` to match the Pinecone index dimension.

Gemini TTS uses `GEMINI_TTS_MODEL` and `GEMINI_TTS_VOICE` from `.env.example`. If TTS is unavailable, the Live view falls back to browser `SpeechSynthesis`.

## Demo Flow

1. Open the app.
2. Click `Load Demo`.
3. Mesh indexes demo memory automatically. The memory status shows whether Pinecone or local fallback served the request.
4. Choose the `Graph` view to see shared context across meetings.
5. Open a meeting and switch between `Notes` and `Diagram`.
6. Search for `pricing`, `CRM`, `migration`, `risk`, or an owner name.
7. Paste a new transcript and click `Generate Context Map`.
8. Open `Live`, click `Start Listening`, speak a few meeting-style updates, then use `Gemini Recap`.

## Demo Save Point

The branch `demo/gemini-pinecone-savepoint` points to the working Gemini extraction + Pinecone memory demo before live voice expansion.

## Live Conversation

The `Live` view is the next product path beyond transcript upload. It uses browser speech recognition to capture microphone input, posts rolling speech segments to `/api/live/log`, and lets Gemini structured extraction keep a live meeting object updated. This gives Mesh a real conversation input path while preserving transcript upload for fallback and demos.

For spoken output, `Gemini Recap` calls `/api/tts`, which uses Gemini native text-to-speech when `GEMINI_API_KEY` is configured. If Gemini TTS is unavailable, Mesh plays the recap with browser speech synthesis.

## Memory API

Index the demo-shaped meeting objects:

```bash
curl -s http://localhost:4173/api/memory/index \
  -H 'Content-Type: application/json' \
  -d '{
    "meetings": [{
      "id": "meeting_demo",
      "title": "Demo Meeting",
      "createdAt": "2026-06-06T12:00:00.000Z",
      "summary": "The team discussed pricing, blockers, and next steps.",
      "chunks": [{"id":"chunk_1","speaker":"Maya","text":"Decision: keep the starter plan at $29."}],
      "people": [{"name":"Maya"}],
      "topics": [{"id":"topic_1","name":"Pricing Strategy"}],
      "decisions": [{"id":"decision_1","title":"Keep starter at $29","rationale":"It keeps the entry point simple."}],
      "actions": [{"id":"action_1","title":"Draft pricing FAQ","ownerName":"Leo","dueDateText":"Friday"}],
      "blockers": [{"id":"blocker_1","text":"Migration messaging is unclear.","severity":"high"}],
      "diagram": {"title":"Pricing Board","nodes":[],"annotations":[]},
      "diagramIntent": {"reason":"The discussion compares packaging options."}
    }]
  }' | json_pp
```

Search indexed memory:

```bash
curl -s http://localhost:4173/api/memory/search \
  -H 'Content-Type: application/json' \
  -d '{"query":"pricing blocker","entity_type":"all","topK":5}' | json_pp
```

Force no-key fallback testing by running without `.env`:

```bash
mv .env .env.local-test 2>/dev/null || true
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

Then use `Load Demo`, `Index Memory`, and Search. Responses should show `"provider": "local"` and `"fallback": true`.

## Test

Syntax-check the dependency-free app:

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check server.js
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check lib/config.js
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check lib/extraction.js
```

Run the extraction smoke tests:

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node scripts/smoke-test.js
```

Run the static-server smoke tests:

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node scripts/server-smoke-test.js
```

Check runtime health without exposing secrets:

```bash
curl -s http://localhost:4173/api/health | json_pp
```

Run a no-key fallback extraction:

```bash
curl -s http://localhost:4173/api/extract \
  -H 'Content-Type: application/json' \
  -d '{"title":"Fallback Test","transcript":"Maya: Decision: ship the beta because customers asked. Leo: Action item: Maya owns launch note by Friday."}'
```

## Production Upgrade Path

The research report recommends Next.js, TypeScript, Prisma, tldraw, Gemini, Pinecone, LangGraph, and Zoom RTMS. This MVP keeps the same product behavior while avoiding setup friction.

Next upgrade steps:

1. Replace heuristic extraction with Gemini structured JSON outputs.
2. Persist canonical objects in Prisma + SQLite/Postgres.
3. Replace the SVG board with tldraw shapes and bindings.
4. Expand Pinecone memory with richer meeting/entity schemas and long-lived namespace management.
5. Add LangGraph workers for extraction, diagram planning, KG updates, retrieval, and follow-up drafting.
6. Add Zoom RTMS as the live transcript ingestion path.
