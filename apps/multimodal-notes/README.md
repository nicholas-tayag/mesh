# Mesh Multimodal Notes

This app is the richer multimodal product surface for Mesh.

It combines:

- transcript capture
- microphone recording
- live conversation extraction
- Gemini structured meeting intelligence
- Gemini TTS recap
- Gemini whiteboard/sketch analysis
- Pinecone-ready semantic memory
- Markdown + Mermaid visual notes
- PDF export

## Run Locally

```bash
cd apps/multimodal-notes
npm install
npm run dev
```

The app defaults to:

```text
http://localhost:3000
```

## Environment

Copy `.env.example` to `.env` and set the keys you have:

```bash
cp .env.example .env
```

The app still runs without credentials, using local fallback behavior for extraction and memory.

## Core APIs

- `POST /api/extract`
- `POST /api/summarize-transcript`
- `POST /api/summarize-voice`
- `POST /api/live/log`
- `POST /api/tts`
- `POST /api/analyse-whiteboard`
- `POST /api/memory/index`
- `POST /api/memory/search`

## Product Direction

The current root Mesh app remains the fast demo shell. This workspace is intended to become the main Mesh product: a multimodal meeting platform where voice, transcripts, diagrams, whiteboard sketches, search, and spoken recap all share the same meeting memory layer.
