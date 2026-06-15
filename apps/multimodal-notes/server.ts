/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from "express";
import path from "path";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const GEMINI_TTS_MODEL = process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview";
const GEMINI_TTS_VOICE = process.env.GEMINI_TTS_VOICE || "Kore";
const GEMINI_API_BASE = process.env.GEMINI_API_BASE || "https://generativelanguage.googleapis.com";
const PINECONE_NAMESPACE = process.env.PINECONE_NAMESPACE || "mesh-memory";

app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

const memoryStore = new Map<string, MemoryDoc>();
let pineconeHostCache = process.env.PINECONE_HOST || "";

type TranscriptChunk = {
  id: string;
  index: number;
  speaker: string;
  text: string;
};

type MeshMeeting = {
  id: string;
  title: string;
  createdAt: string;
  summary: string;
  markdown: string;
  keyTakeaways: string[];
  chunks: TranscriptChunk[];
  people: Array<{ id: string; name: string; role?: string }>;
  projects: Array<{ id: string; name: string }>;
  topics: Array<{ id: string; name: string }>;
  decisions: Array<{ id: string; title: string; rationale: string; confidence: number; source?: string }>;
  actions: Array<{ id: string; title: string; ownerName: string; dueDateText: string; status: string }>;
  questions: Array<{ id: string; text: string }>;
  blockers: Array<{ id: string; text: string; severity: string }>;
  diagramIntent: {
    shouldVisualize: boolean;
    visualizationType: "flowchart" | "relationship_map" | "timeline" | "comparison";
    confidence: number;
    reason: string;
    suggestedTitle: string;
  };
  diagram: { title: string; type: string; mermaid: string };
  rawTranscriptUsed: string;
};

type MemoryDoc = {
  id: string;
  title: string;
  text: string;
  type: string;
  metadata: {
    meeting_id: string;
    meeting_title: string;
    entity_type: string;
    entity_name: string;
    entity_title: string;
    owners: string[];
    created_at: string;
  };
};

const EXTRACTION_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    key_takeaways: { type: "array", items: { type: "string" } },
    action_items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          owner: { type: "string" },
          due_date: { type: "string" },
          status: { type: "string" }
        }
      }
    },
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          rationale: { type: "string" },
          confidence: { type: "number" },
          source: { type: "string" }
        }
      }
    },
    topics: { type: "array", items: { type: "string" } },
    people: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          role: { type: "string" }
        }
      }
    },
    projects: { type: "array", items: { type: "string" } },
    questions: { type: "array", items: { type: "string" } },
    blockers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          severity: { type: "string" }
        }
      }
    },
    diagram_intent: {
      type: "object",
      properties: {
        should_visualize: { type: "boolean" },
        visualization_type: { type: "string" },
        confidence: { type: "number" },
        reason: { type: "string" },
        suggested_title: { type: "string" }
      }
    }
  },
  required: ["summary", "key_takeaways", "action_items", "decisions", "topics", "people", "projects", "questions", "blockers", "diagram_intent"]
};

app.post("/api/extract", async (req, res) => {
  try {
    const result = await extractMeeting(req.body || {});
    res.json(result);
  } catch (error: any) {
    res.status(error.statusCode || 500).json({ ok: false, error: error.message || "Extraction failed" });
  }
});

app.post("/api/summarize-transcript", async (req, res) => {
  try {
    const result = await extractMeeting({
      title: req.body.meetingContext || req.body.title,
      transcript: req.body.transcript
    });
    res.json(meetingToSummary(result.meeting));
  } catch (error: any) {
    res.status(400).json({ error: error.message || "Transcript summarization failed" });
  }
});

app.post("/api/summarize-voice", async (req, res) => {
  const { audioData, mimeType, alternateTranscriptionText, durationSeconds } = req.body || {};
  try {
    const transcript = audioData && GEMINI_API_KEY
      ? await transcribeAudio(audioData, mimeType || "audio/webm")
      : alternateTranscriptionText || "Live voice memo captured for Mesh.";
    const result = await extractMeeting({ title: "Voice Capture", transcript });
    res.json({
      ...meetingToSummary(result.meeting),
      duration: durationSeconds ? `${durationSeconds} seconds` : undefined
    });
  } catch (error: any) {
    const transcript = alternateTranscriptionText || "Voice capture failed, but Mesh preserved a local fallback memo.";
    const result = buildFallbackMeeting("Voice Capture", transcript);
    res.json(meetingToSummary(result));
  }
});

app.post("/api/live/log", async (req, res) => {
  const segments = Array.isArray(req.body?.segments) ? req.body.segments : [];
  const transcript = segments
    .map((segment: any) => `${segment.speaker || "Speaker"}: ${segment.text || ""}`.trim())
    .filter((line: string) => line && !line.endsWith(":"))
    .join("\n");
  if (!transcript) {
    res.json({ ok: true, meeting: null, extraction: { source: "none", fallback: true, reason: "No speech captured yet." } });
    return;
  }
  try {
    const result = await extractMeeting({ title: req.body?.title || "Live Conversation", transcript });
    res.json({ ok: true, ...result, segment_count: segments.length });
  } catch (error: any) {
    res.status(500).json({ ok: false, error: error.message || "Live logging failed" });
  }
});

app.post("/api/tts", async (req, res) => {
  const text = String(req.body?.text || "").replace(/\s+/g, " ").trim();
  if (!text) {
    res.status(400).json({ ok: false, error: "Text is required for TTS." });
    return;
  }
  if (!GEMINI_API_KEY) {
    res.json({ ok: true, fallback: true, provider: "browser-speech", message: "Missing GEMINI_API_KEY; use browser speech fallback." });
    return;
  }
  try {
    const modelPath = GEMINI_TTS_MODEL.startsWith("models/") ? GEMINI_TTS_MODEL : `models/${GEMINI_TTS_MODEL}`;
    const payload = await geminiGenerate(modelPath, {
      contents: [{ parts: [{ text: `${req.body?.style || "Say clearly"}: ${text}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: req.body?.voice || GEMINI_TTS_VOICE }
          }
        }
      }
    });
    const part = payload.candidates?.[0]?.content?.parts?.find((candidatePart: any) => candidatePart.inlineData || candidatePart.inline_data);
    const base64 = part?.inlineData?.data || part?.inline_data?.data;
    const mimeType = part?.inlineData?.mimeType || part?.inline_data?.mime_type || "audio/pcm;rate=24000";
    if (!base64) throw new Error("Gemini did not return audio.");
    const wav = pcmToWav(Buffer.from(base64, "base64"), sampleRateFromMime(mimeType));
    res.json({
      ok: true,
      fallback: false,
      provider: "gemini-tts",
      model: GEMINI_TTS_MODEL,
      voice: req.body?.voice || GEMINI_TTS_VOICE,
      mimeType: "audio/wav",
      audioBase64: wav.toString("base64")
    });
  } catch (error: any) {
    res.json({ ok: true, fallback: true, provider: "browser-speech", message: `${error.message || "Gemini TTS failed"}; use browser speech fallback.` });
  }
});

app.post("/api/memory/index", async (req, res) => {
  try {
    const docs = normalizeDocs(req.body || {});
    docs.forEach((doc) => memoryStore.set(doc.id, doc));
    if (!hasPineconeConfig()) {
      res.json(memoryIndexResponse("local", docs, "Missing Pinecone or Gemini embedding credentials."));
      return;
    }
    try {
      await indexPinecone(docs);
      res.json(memoryIndexResponse("pinecone", docs, "Indexed Mesh memory in Pinecone."));
    } catch (error: any) {
      res.json(memoryIndexResponse("local", docs, `Pinecone unavailable; local fallback indexed ${docs.length} docs. ${error.message}`));
    }
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error.message || "Indexing failed" });
  }
});

app.post("/api/memory/search", async (req, res) => {
  try {
    const query = String(req.body?.query || "").trim();
    const entityType = req.body?.entity_type || req.body?.type || "all";
    const topK = clamp(Number(req.body?.topK || req.body?.limit || 12), 1, 50);
    const inlineDocs = normalizeDocs(req.body || {});
    inlineDocs.forEach((doc) => memoryStore.set(doc.id, doc));
    if (hasPineconeConfig() && query) {
      try {
        const results = await searchPinecone(query, entityType, topK);
        res.json(memorySearchResponse("pinecone", results, query, entityType));
        return;
      } catch (error: any) {
        const results = searchLocal(query, entityType, topK, inlineDocs);
        res.json(memorySearchResponse("local", results, query, entityType, `Pinecone unavailable; served local fallback. ${error.message}`));
        return;
      }
    }
    const docs = inlineDocs.length ? inlineDocs : [...memoryStore.values()];
    const results = searchLocal(query, entityType, topK, docs);
    res.json(memorySearchResponse("local", results, query, entityType, hasPineconeConfig() ? "Enter a query to search Pinecone." : "Missing Pinecone or Gemini embedding credentials."));
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error.message || "Search failed" });
  }
});

app.post("/api/semantic-memory-search", async (req, res) => {
  const query = String(req.body?.query || "").trim();
  const activeText = req.body?.activeMeetingTranscript || "";
  const docs = activeText
    ? normalizeDocs({ meetings: [buildFallbackMeeting("Active Meeting", activeText)] })
    : [...memoryStore.values()];
  const results = searchLocal(query, "all", 8, docs).map((doc) => ({
    id: doc.id,
    meetingTitle: doc.metadata.meeting_title,
    date: doc.metadata.created_at ? new Date(doc.metadata.created_at).toLocaleDateString() : "Today",
    matchedText: doc.text,
    score: doc.score || 0,
    contextSegment: doc.metadata.entity_title
  }));
  res.json({ results });
});

app.post("/api/analyse-whiteboard", async (req, res) => {
  const imageData = String(req.body?.imageData || "");
  if (!imageData) {
    res.status(400).json({ error: "No image data sent" });
    return;
  }
  const rawBase64 = imageData.replace(/^data:image\/\w+;base64,/, "");
  if (!GEMINI_API_KEY) {
    res.json({ analysis: "### Whiteboard insight\n\nGemini Vision is not configured, but Mesh captured this sketch as a multimodal artifact. Add labels for decisions, owners, and blockers so the drawing can connect to meeting memory." });
    return;
  }
  try {
    const payload = await geminiGenerate(`models/${GEMINI_MODEL}`, {
      contents: [
        { parts: [
          { inlineData: { mimeType: "image/png", data: rawBase64 } },
          { text: "Analyze this whiteboard sketch as a meeting artifact. Return concise Markdown with detected structure, decisions, blockers, tasks, and how it should connect to Mesh memory." }
        ] }
      ]
    });
    res.json({ analysis: geminiText(payload) || "Gemini analyzed the sketch." });
  } catch (error: any) {
    res.json({ analysis: `### Whiteboard insight\n\nGemini Vision was unavailable: ${error.message}. Mesh still preserved the sketch for follow-up.` });
  }
});

async function extractMeeting({ title = "", transcript = "" }: { title?: string; transcript?: string }) {
  const cleanTitle = String(title || "").trim();
  const cleanTranscript = String(transcript || "").trim();
  if (!cleanTranscript) {
    const error: any = new Error("Transcript is required");
    error.statusCode = 400;
    throw error;
  }
  if (!GEMINI_API_KEY) {
    return {
      ok: true,
      meeting: buildFallbackMeeting(cleanTitle, cleanTranscript),
      extraction: { source: "heuristic", fallback: true, reason: "GEMINI_API_KEY is not configured." }
    };
  }
  try {
    const payload = await geminiGenerate(`models/${GEMINI_MODEL}`, {
      contents: [{ role: "user", parts: [{ text: extractionPrompt(cleanTitle, cleanTranscript) }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        responseJsonSchema: EXTRACTION_SCHEMA
      }
    });
    const raw = parseJsonOutput(geminiText(payload));
    return {
      ok: true,
      meeting: normalizeExtraction(raw, cleanTitle, cleanTranscript),
      extraction: { source: "gemini", fallback: false, model: GEMINI_MODEL }
    };
  } catch (error: any) {
    return {
      ok: true,
      meeting: buildFallbackMeeting(cleanTitle, cleanTranscript),
      extraction: { source: "heuristic", fallback: true, reason: `Gemini extraction failed: ${error.message}` }
    };
  }
}

async function transcribeAudio(audioData: string, mimeType: string) {
  const payload = await geminiGenerate(`models/${GEMINI_MODEL}`, {
    contents: [{
      parts: [
        { inlineData: { mimeType, data: audioData } },
        { text: "Transcribe this audio accurately as meeting dialogue. Include speaker labels if they are inferable." }
      ]
    }]
  });
  return geminiText(payload) || "";
}

async function geminiGenerate(modelPath: string, body: unknown) {
  const cleanModel = modelPath.replace(/^models\//, "");
  const response = await fetch(`${GEMINI_API_BASE.replace(/\/$/, "")}/v1beta/models/${cleanModel}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": GEMINI_API_KEY
    },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `${response.status} ${response.statusText}`);
  return payload;
}

function extractionPrompt(title: string, transcript: string) {
  return `Extract meeting intelligence for Mesh, a multimodal notes and visual memory platform.

Return only JSON matching the schema. Prefer empty arrays over invented facts. Use visualization_type values: relationship_map, flowchart, timeline, comparison.

Meeting title: ${title || "Untitled"}

Transcript:
${transcript}`;
}

function buildFallbackMeeting(title: string, transcript: string): MeshMeeting {
  const chunks = splitTranscript(transcript);
  const people = unique(chunks.map((chunk) => chunk.speaker).filter((speaker) => speaker !== "Unknown")).map((name) => ({ id: uid("person"), name }));
  const decisions = chunks.filter((chunk) => /decision:/i.test(chunk.text)).map((chunk) => ({
    id: uid("decision"),
    title: sentence(chunk.text.replace(/^Decision:\s*/i, "")),
    rationale: "Captured from conversation.",
    confidence: 0.72,
    source: chunk.text
  }));
  const actions = chunks.filter((chunk) => /action item|owns|owner|due|by (monday|tuesday|wednesday|thursday|friday)/i.test(chunk.text)).map((chunk) => ({
    id: uid("action"),
    title: sentence(chunk.text.replace(/^Action item:\s*/i, "")),
    ownerName: chunk.text.match(/\b([A-Z][a-z]+)\s+owns\b/)?.[1] || chunk.text.match(/\bOwner\s+([A-Z][a-z]+)\b/i)?.[1] || "Unassigned",
    dueDateText: chunk.text.match(/\b(?:due|by)\s+([^.,]+)$/i)?.[1] || "No due date",
    status: "open"
  }));
  const blockers = chunks.filter((chunk) => /blocker|blocked|risk|dependency|not approved/i.test(chunk.text)).map((chunk) => ({
    id: uid("blocker"),
    text: sentence(chunk.text.replace(/^Blocker:\s*/i, "")),
    severity: /risk|not approved|blocked/i.test(chunk.text) ? "high" : "medium"
  }));
  const topicNames = unique(chunks.flatMap((chunk) => {
    const values: string[] = [];
    if (/pricing/i.test(chunk.text)) values.push("Pricing Strategy");
    if (/crm|migration/i.test(chunk.text)) values.push("CRM Migration");
    if (/whiteboard|diagram|sketch/i.test(chunk.text)) values.push("Visual Planning");
    if (/launch/i.test(chunk.text)) values.push("Launch Readiness");
    return values;
  }));
  const topics = topicNames.map((name) => ({ id: uid("topic"), name }));
  const projects = unique(chunks.flatMap((chunk) => [...chunk.text.matchAll(/\bProject\s+([A-Z][A-Za-z0-9-]+)/g)].map((match) => `Project ${match[1]}`))).map((name) => ({ id: uid("project"), name }));
  const questions = chunks.filter((chunk) => /\bQuestion:|\?/.test(chunk.text)).map((chunk) => ({ id: uid("question"), text: sentence(chunk.text.replace(/^Question:\s*/i, "")) }));
  const summary = `Mesh captured ${chunks.length} conversation turn${chunks.length === 1 ? "" : "s"} with ${decisions.length} decision${decisions.length === 1 ? "" : "s"}, ${actions.length} action item${actions.length === 1 ? "" : "s"}, and ${blockers.length} blocker${blockers.length === 1 ? "" : "s"}.`;
  const diagramIntent = chooseDiagram(transcript, topics.length);
  const meeting: MeshMeeting = {
    id: uid("meeting"),
    title: title || "Mesh Meeting",
    createdAt: new Date().toISOString(),
    summary,
    markdown: "",
    keyTakeaways: [summary],
    chunks,
    people,
    projects,
    topics,
    decisions,
    actions,
    questions,
    blockers,
    diagramIntent,
    diagram: buildDiagram(title || "Mesh Meeting", diagramIntent, decisions, actions, blockers, topics),
    rawTranscriptUsed: transcript
  };
  meeting.markdown = meetingMarkdown(meeting);
  return meeting;
}

function normalizeExtraction(raw: any, title: string, transcript: string): MeshMeeting {
  const chunks = splitTranscript(transcript);
  const diagramIntent = {
    shouldVisualize: Boolean(raw.diagram_intent?.should_visualize),
    visualizationType: cleanViz(raw.diagram_intent?.visualization_type),
    confidence: Number(raw.diagram_intent?.confidence || 0.7),
    reason: String(raw.diagram_intent?.reason || "Mesh found connected structure in this conversation."),
    suggestedTitle: String(raw.diagram_intent?.suggested_title || "Context Map")
  };
  const meeting: MeshMeeting = {
    id: uid("meeting"),
    title: title || firstLineTitle(raw.summary) || "Mesh Meeting",
    createdAt: new Date().toISOString(),
    summary: String(raw.summary || ""),
    markdown: "",
    keyTakeaways: asStrings(raw.key_takeaways),
    chunks,
    people: asObjects(raw.people).map((person: any) => ({ id: uid("person"), name: String(person.name || person), role: person.role || "Participant" })),
    projects: asStrings(raw.projects).map((name) => ({ id: uid("project"), name })),
    topics: asStrings(raw.topics).map((name) => ({ id: uid("topic"), name })),
    decisions: asObjects(raw.decisions).map((decision: any) => ({ id: uid("decision"), title: String(decision.title || "Decision"), rationale: String(decision.rationale || ""), confidence: Number(decision.confidence || 0.75), source: decision.source })),
    actions: asObjects(raw.action_items).map((action: any) => ({ id: uid("action"), title: String(action.title || "Action item"), ownerName: String(action.owner || "Unassigned"), dueDateText: String(action.due_date || "No due date"), status: String(action.status || "open") })),
    questions: asStrings(raw.questions).map((text) => ({ id: uid("question"), text })),
    blockers: asObjects(raw.blockers).map((blocker: any) => ({ id: uid("blocker"), text: String(blocker.text || blocker), severity: String(blocker.severity || "medium") })),
    diagramIntent,
    diagram: { title: "", type: "", mermaid: "" },
    rawTranscriptUsed: transcript
  };
  meeting.diagram = buildDiagram(meeting.title, diagramIntent, meeting.decisions, meeting.actions, meeting.blockers, meeting.topics);
  meeting.markdown = meetingMarkdown(meeting);
  return meeting;
}

function meetingMarkdown(meeting: MeshMeeting) {
  const actions = meeting.actions.length ? meeting.actions.map((item) => `- [ ] ${item.title} — ${item.ownerName} (${item.dueDateText})`).join("\n") : "- None captured";
  const decisions = meeting.decisions.length ? meeting.decisions.map((item) => `- **${item.title}** — ${item.rationale}`).join("\n") : "- None captured";
  const blockers = meeting.blockers.length ? meeting.blockers.map((item) => `- ${item.severity}: ${item.text}`).join("\n") : "- None captured";
  const topics = meeting.topics.length ? meeting.topics.map((item) => `\`${item.name}\``).join(" ") : "`General`";
  return `### Summary\n\n${meeting.summary}\n\n### Topics\n\n${topics}\n\n### Decisions\n\n${decisions}\n\n### Action Items\n\n${actions}\n\n### Blockers\n\n${blockers}\n\n### Visual Map\n\n\`\`\`mermaid\n${meeting.diagram.mermaid}\n\`\`\``;
}

function meetingToSummary(meeting: MeshMeeting) {
  return {
    title: meeting.title,
    markdown: meeting.markdown,
    duration: `${meeting.chunks.length} turns`,
    date: new Date(meeting.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
    rawTranscriptUsed: meeting.rawTranscriptUsed,
    meeting
  };
}

function buildDiagram(title: string, intent: MeshMeeting["diagramIntent"], decisions: MeshMeeting["decisions"], actions: MeshMeeting["actions"], blockers: MeshMeeting["blockers"], topics: MeshMeeting["topics"]) {
  const safeTitle = mermaidLabel(title);
  let mermaid = `graph TD\n  Meeting["${safeTitle}"]`;
  topics.slice(0, 4).forEach((topic, index) => {
    mermaid += `\n  Topic${index}["${mermaidLabel(topic.name)}"]\n  Meeting --> Topic${index}`;
  });
  decisions.slice(0, 4).forEach((decision, index) => {
    mermaid += `\n  Decision${index}["Decision: ${mermaidLabel(decision.title)}"]\n  Meeting --> Decision${index}`;
  });
  actions.slice(0, 4).forEach((action, index) => {
    mermaid += `\n  Action${index}["${mermaidLabel(action.ownerName)} owns ${mermaidLabel(action.title)}"]\n  Meeting --> Action${index}`;
  });
  blockers.slice(0, 3).forEach((blocker, index) => {
    mermaid += `\n  Blocker${index}["Blocker: ${mermaidLabel(blocker.text)}"]\n  Blocker${index} --> Meeting`;
  });
  return { title: intent.suggestedTitle || "Context Map", type: intent.visualizationType, mermaid };
}

function chooseDiagram(transcript: string, topicCount: number): MeshMeeting["diagramIntent"] {
  if (/step|then|first|flowchart|sequential|import|export/i.test(transcript)) return { shouldVisualize: true, visualizationType: "flowchart", confidence: 0.88, reason: "The conversation describes ordered work.", suggestedTitle: "Process Flow" };
  if (/compare|option|starter|pro|business/i.test(transcript)) return { shouldVisualize: true, visualizationType: "comparison", confidence: 0.8, reason: "The conversation compares options.", suggestedTitle: "Comparison Board" };
  return { shouldVisualize: topicCount > 1, visualizationType: "relationship_map", confidence: 0.72, reason: "Mesh found related topics, people, and artifacts.", suggestedTitle: "Context Map" };
}

function normalizeDocs(body: any): MemoryDoc[] {
  if (Array.isArray(body.docs)) return body.docs.map(cleanDoc).filter(Boolean);
  if (Array.isArray(body.meetings)) return buildMemoryDocs(body.meetings);
  if (body.meeting) return buildMemoryDocs([body.meeting]);
  return [];
}

function buildMemoryDocs(meetings: MeshMeeting[]): MemoryDoc[] {
  return meetings.flatMap((meeting) => {
    const base = { meeting_id: meeting.id, meeting_title: meeting.title, created_at: meeting.createdAt };
    const docs = [
      memoryDoc("summary", "Summary", meeting.summary, base, "Summary", meeting.people?.map((person) => person.name)),
      ...(meeting.chunks || []).map((item) => memoryDoc("transcript_chunk", `${item.speaker} chunk`, item.text, base, item.speaker, item.speaker === "Unknown" ? [] : [item.speaker])),
      ...(meeting.decisions || []).map((item) => memoryDoc("decision", item.title, `${item.rationale} ${item.source || ""}`, base, item.title)),
      ...(meeting.actions || []).map((item) => memoryDoc("action_item", item.title, `${item.title} ${item.ownerName} ${item.dueDateText}`, base, item.title, [item.ownerName])),
      ...(meeting.topics || []).map((item) => memoryDoc("topic_card", item.name, `${item.name} ${meeting.summary}`, base, item.name)),
      ...(meeting.blockers || []).map((item) => memoryDoc("blocker_card", "Blocker", `${item.text} ${item.severity}`, base, item.text)),
      memoryDoc("diagram_caption", meeting.diagram?.title || "Diagram", `${meeting.diagram?.title || ""} ${meeting.diagramIntent?.reason || ""} ${meeting.diagram?.mermaid || ""}`, base, meeting.diagram?.title || "Diagram")
    ];
    return docs.filter((doc) => doc.text);
  });
}

function memoryDoc(type: string, title: string, text: string, base: any, entityName: string, owners: string[] = []): MemoryDoc {
  return {
    id: `mesh:${slug(`${base.meeting_id}:${type}:${title}:${entityName}`)}`,
    title,
    text: String(text || "").replace(/\s+/g, " ").trim(),
    type,
    metadata: {
      meeting_id: String(base.meeting_id || ""),
      meeting_title: String(base.meeting_title || ""),
      entity_type: type,
      entity_name: String(entityName || title).slice(0, 240),
      entity_title: String(title || entityName).slice(0, 240),
      owners: unique(owners || []),
      created_at: String(base.created_at || new Date().toISOString())
    }
  };
}

function cleanDoc(doc: any) {
  if (!doc || !doc.text) return null;
  return memoryDoc(doc.type || doc.metadata?.entity_type || "memory", doc.title || doc.metadata?.entity_title || "Memory", doc.text, {
    meeting_id: doc.metadata?.meeting_id || doc.meeting_id || "external",
    meeting_title: doc.metadata?.meeting_title || doc.meeting_title || "External memory",
    created_at: doc.metadata?.created_at || doc.created_at || new Date().toISOString()
  }, doc.metadata?.entity_name || doc.entity_name || doc.title || "Memory", doc.metadata?.owners || doc.owners || []);
}

function searchLocal(query: string, entityType: string, topK: number, docs: MemoryDoc[]) {
  return docs
    .filter((doc) => entityType === "all" || doc.metadata.entity_type === entityType)
    .map((doc) => ({ ...doc, score: localScore(doc, query) }))
    .filter((doc) => !query || doc.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function localScore(doc: MemoryDoc, query: string) {
  if (!query) return 1;
  const terms = tokenize(query);
  const haystack = tokenize(`${doc.title} ${doc.text} ${doc.metadata.meeting_title} ${doc.metadata.entity_name} ${doc.metadata.owners.join(" ")}`);
  const set = new Set(haystack);
  if (!terms.length) return 0;
  let score = 0;
  for (const term of terms) {
    if (set.has(term)) score += 2;
    score += haystack.filter((word) => word.includes(term) || term.includes(word)).length * 0.25;
  }
  return Number((score / terms.length).toFixed(4));
}

function memoryIndexResponse(provider: string, docs: MemoryDoc[], message: string) {
  return { ok: true, provider, fallback: provider !== "pinecone", indexed_count: docs.length, docs, message };
}

function memorySearchResponse(provider: string, results: Array<MemoryDoc & { score?: number }>, query: string, entityType: string, message = "") {
  return { ok: true, provider, fallback: provider !== "pinecone", query, entity_type: entityType, count: results.length, results, message };
}

function hasPineconeConfig() {
  return Boolean(process.env.PINECONE_API_KEY && process.env.PINECONE_INDEX_NAME && GEMINI_API_KEY);
}

async function indexPinecone(docs: MemoryDoc[]) {
  const vectors = [];
  for (const batch of batches(docs, 32)) {
    const embeddings = await embedTexts(batch.map((doc) => `${doc.title}\n${doc.text}`));
    vectors.push(...batch.map((doc, index) => ({ id: doc.id, values: embeddings[index], metadata: { ...doc.metadata, title: doc.title, text: doc.text.slice(0, 4000) } })));
  }
  const host = await pineconeHost();
  for (const batch of batches(vectors, 100)) {
    await pineconeRequest(host, "/vectors/upsert", { vectors: batch, namespace: PINECONE_NAMESPACE });
  }
}

async function searchPinecone(query: string, entityType: string, topK: number) {
  const [vector] = await embedTexts([query]);
  const body: any = { vector, topK, includeMetadata: true, namespace: PINECONE_NAMESPACE };
  if (entityType !== "all") body.filter = { entity_type: { "$eq": entityType } };
  const payload = await pineconeRequest(await pineconeHost(), "/query", body);
  return (payload.matches || []).map((match: any) => {
    const metadata = match.metadata || {};
    return {
      id: match.id,
      score: Number(match.score || 0),
      title: metadata.entity_title || metadata.title || "Memory",
      text: metadata.text || "",
      type: metadata.entity_type || "memory",
      metadata: {
        meeting_id: metadata.meeting_id || "",
        meeting_title: metadata.meeting_title || "",
        entity_type: metadata.entity_type || "memory",
        entity_name: metadata.entity_name || metadata.entity_title || "",
        entity_title: metadata.entity_title || metadata.title || "",
        owners: Array.isArray(metadata.owners) ? metadata.owners : [],
        created_at: metadata.created_at || ""
      }
    };
  });
}

async function embedTexts(texts: string[]) {
  const model = process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001";
  const modelPath = model.startsWith("models/") ? model : `models/${model}`;
  const response = await fetch(`${GEMINI_API_BASE}/v1beta/${modelPath}:batchEmbedContents`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_API_KEY },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: modelPath,
        content: { parts: [{ text }] },
        output_dimensionality: Number(process.env.GEMINI_EMBEDDING_DIMENSIONS || 768)
      }))
    })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Gemini embedding failed with ${response.status}`);
  return (payload.embeddings || []).map((embedding: any) => normalizeVector(embedding.values || []));
}

async function pineconeHost() {
  if (pineconeHostCache) return pineconeHostCache.replace(/^https?:\/\//, "");
  const response = await fetch(`https://api.pinecone.io/indexes/${encodeURIComponent(process.env.PINECONE_INDEX_NAME || "")}`, {
    headers: { "Api-Key": process.env.PINECONE_API_KEY || "", "X-Pinecone-Api-Version": process.env.PINECONE_API_VERSION || "2025-10" }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.host) throw new Error(payload.error?.message || `Pinecone describe index failed with ${response.status}`);
  pineconeHostCache = payload.host;
  return pineconeHostCache.replace(/^https?:\/\//, "");
}

async function pineconeRequest(host: string, pathname: string, body: unknown) {
  const response = await fetch(`https://${host}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Api-Key": process.env.PINECONE_API_KEY || "", "X-Pinecone-Api-Version": process.env.PINECONE_API_VERSION || "2025-10" },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Pinecone ${pathname} failed with ${response.status}`);
  return payload;
}

function parseJsonOutput(text: string) {
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const candidates = [text, stripped, stripped.match(/\{[\s\S]*\}/)?.[0] || "", stripped.replace(/,\s*([}\]])/g, "$1")].filter(Boolean);
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("Could not parse Gemini JSON.");
}

function splitTranscript(transcript: string): TranscriptChunk[] {
  return transcript.split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line, index) => {
    const match = line.match(/^([^:]{2,40}):\s*(.*)$/);
    return { id: uid("chunk"), index, speaker: match ? match[1].trim() : "Unknown", text: match ? match[2].trim() : line };
  });
}

function geminiText(payload: any) {
  return (payload.candidates || []).flatMap((candidate: any) => candidate.content?.parts || []).map((part: any) => part.text || "").join("\n").trim();
}

function firstLineTitle(value: string) {
  return String(value || "").split(/[.\n]/)[0].slice(0, 80);
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item || "").trim()).filter(Boolean) : [];
}

function asObjects(value: unknown): any[] {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function cleanViz(value: string): MeshMeeting["diagramIntent"]["visualizationType"] {
  return ["flowchart", "relationship_map", "timeline", "comparison"].includes(value) ? value as MeshMeeting["diagramIntent"]["visualizationType"] : "relationship_map";
}

function sentence(text: string) {
  const clean = String(text || "").trim().replace(/\s+/g, " ");
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : "";
}

function unique(values: string[]) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function tokenize(value: string) {
  return String(value || "").toLowerCase().match(/[a-z0-9]+/g) || [];
}

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function slug(value: string) {
  return String(value || "memory").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 180) || "memory";
}

function mermaidLabel(value: string) {
  return String(value || "").replace(/"/g, "'").slice(0, 80);
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function batches<T>(items: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

function normalizeVector(values: number[]) {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return norm ? values.map((value) => value / norm) : values;
}

function sampleRateFromMime(mimeType: string) {
  return Number(String(mimeType || "").match(/rate=(\d+)/)?.[1] || 24000);
}

function pcmToWav(pcm: Buffer, sampleRate: number) {
  const header = Buffer.alloc(44);
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * bitsPerSample / 8;
  const blockAlign = channels * bitsPerSample / 8;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[MESH SERVER] Running on http://localhost:${PORT}`);
  });
}

startServer();
