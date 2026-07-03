const http = require("http");
const fs = require("fs");
const path = require("path");
const { extractMeeting } = require("./lib/extraction");
const config = require("./lib/config");

const root = __dirname;
loadEnvFile(path.join(root, ".env"));
const port = Number(process.env.PORT || 4173);

const memoryStore = new Map();
let pineconeHostCache = process.env.PINECONE_HOST || "";

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (request.method === "OPTIONS") {
    response.writeHead(204, corsHeaders());
    response.end();
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, healthPayload());
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/extract") {
    try {
      const body = await readJsonBody(request);
      const result = await extractMeeting(body);
      sendJson(response, 200, result);
    } catch (error) {
      sendJson(response, error.statusCode || 500, { error: error.message || "Extraction failed" });
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/memory/index") {
    await handleMemoryIndex(request, response);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/memory/search") {
    await handleMemorySearch(request, response);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/live/log") {
    await handleLiveLog(request, response);
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tts") {
    await handleTts(request, response);
    return;
  }

  const requestedPath = url.pathname === "/" ? "/index.html" : decodePathname(url.pathname);
  if (!requestedPath) {
    response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Bad request");
    return;
  }
  const relativePath = requestedPath.replace(/^[/\\]+/, "");
  const filePath = path.resolve(root, relativePath);

  if (!isPathInsideRoot(filePath) || !isPublicAssetPath(relativePath)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": types[path.extname(filePath)] || "application/octet-stream" });
    response.end(data);
  });
});

server.listen(port, () => {
  console.log(`Mesh running at http://localhost:${port}`);
});

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
      if (Buffer.byteLength(raw) > config.maxRequestBytes) {
        const error = new Error("Request body is too large");
        error.statusCode = 413;
        reject(error);
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const error = new Error("Request body must be valid JSON");
        error.statusCode = 400;
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    ...corsHeaders(),
    "Content-Type": "application/json; charset=utf-8"
  });
  response.end(JSON.stringify(payload));
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  };
}

function decodePathname(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function isPublicAssetPath(requestPath) {
  const segments = String(requestPath || "")
    .split(/[\\/]+/)
    .filter(Boolean);
  return segments.every((segment) => !segment.startsWith("."));
}

function isPathInsideRoot(filePath) {
  const relative = path.relative(root, filePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function healthPayload() {
  return {
    ok: true,
    service: "mesh",
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.round(process.uptime()),
    memory_docs: memoryStore.size,
    integrations: {
      gemini_extraction: Boolean(config.geminiApiKey),
      gemini_model: config.geminiModel,
      gemini_tts: Boolean(config.geminiApiKey),
      gemini_tts_model: config.geminiTtsModel,
      pinecone_memory: hasPineconeConfig(),
      pinecone_index_configured: Boolean(process.env.PINECONE_INDEX_NAME),
      pinecone_host_configured: Boolean(process.env.PINECONE_HOST || pineconeHostCache)
    }
  };
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const [key, ...valueParts] = trimmed.split("=");
    const value = valueParts.join("=").trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[key.trim()]) process.env[key.trim()] = value;
  }
}

async function handleMemoryIndex(request, response) {
  try {
    const body = await readJsonBody(request);
    const docs = normalizeDocs(body);
    indexLocal(docs);

    const pineconeReady = hasPineconeConfig();
    if (!pineconeReady) {
      sendJson(response, 200, memoryIndexResponse("local", docs, "Missing Pinecone or Gemini embedding credentials."));
      return;
    }

    try {
      await indexPinecone(docs);
      sendJson(response, 200, memoryIndexResponse("pinecone", docs, "Indexed memory in Pinecone."));
    } catch (error) {
      sendJson(response, 200, memoryIndexResponse("local", docs, `Pinecone unavailable; local fallback indexed ${docs.length} docs. ${error.message}`));
    }
  } catch (error) {
    sendJson(response, 400, { ok: false, error: error.message });
  }
}

async function handleMemorySearch(request, response) {
  try {
    const body = await readJsonBody(request);
    const query = String(body.query || "").trim();
    const entityType = body.entity_type || body.type || "all";
    const topK = clamp(Number(body.topK || body.limit || 12), 1, 50);
    const inlineDocs = normalizeDocs(body);
    if (inlineDocs.length) indexLocal(inlineDocs);
    const diagnostics = memorySearchDiagnostics(topK, inlineDocs.length);

    if (hasPineconeConfig() && query) {
      try {
        const results = await searchPinecone(query, entityType, topK);
        sendJson(response, 200, memorySearchResponse("pinecone", results, query, entityType, "", diagnostics));
        return;
      } catch (error) {
        const message = `Pinecone unavailable; served local fallback. ${error.message}`;
        const results = searchLocal(query, entityType, topK, inlineDocs);
        sendJson(response, 200, memorySearchResponse("local", results, query, entityType, message, diagnostics));
        return;
      }
    }

    const reason = hasPineconeConfig() ? "Enter a query to search Pinecone." : "Missing Pinecone or Gemini embedding credentials.";
    const results = searchLocal(query, entityType, topK, inlineDocs);
    sendJson(response, 200, memorySearchResponse("local", results, query, entityType, reason, diagnostics));
  } catch (error) {
    sendJson(response, 400, { ok: false, error: error.message });
  }
}

async function handleLiveLog(request, response) {
  try {
    const body = await readJsonBody(request);
    const segments = Array.isArray(body.segments) ? body.segments : [];
    const title = String(body.title || "Live Conversation").trim() || "Live Conversation";
    const transcript = segments
      .map((segment) => {
        const speaker = String(segment.speaker || "Speaker").trim() || "Speaker";
        const text = String(segment.text || "").trim();
        return text ? `${speaker}: ${text}` : "";
      })
      .filter(Boolean)
      .join("\n");

    if (!transcript) {
      sendJson(response, 200, {
        ok: true,
        meeting: null,
        extraction: { source: "none", fallback: true, reason: "No speech has been captured yet." }
      });
      return;
    }

    const result = await extractMeeting({ title, transcript });
    sendJson(response, 200, {
      ok: true,
      meeting: result.meeting,
      extraction: result.extraction,
      segment_count: segments.length
    });
  } catch (error) {
    sendJson(response, error.statusCode || 500, { ok: false, error: error.message || "Live logging failed" });
  }
}

async function handleTts(request, response) {
  try {
    const body = await readJsonBody(request);
    const text = String(body.text || "").replace(/\s+/g, " ").trim();
    const style = String(body.style || "Say clearly and warmly").trim();
    const voice = String(body.voice || config.geminiTtsVoice).trim() || config.geminiTtsVoice;
    if (!text) {
      sendJson(response, 400, { ok: false, error: "Text is required for TTS." });
      return;
    }
    if (!config.geminiApiKey) {
      sendJson(response, 200, {
        ok: true,
        fallback: true,
        provider: "browser-speech",
        message: "Missing GEMINI_API_KEY; use browser SpeechSynthesis fallback."
      });
      return;
    }

    const modelPath = config.geminiTtsModel.startsWith("models/") ? config.geminiTtsModel : `models/${config.geminiTtsModel}`;
    const geminiResponse = await fetch(`${config.geminiApiBase}/v1beta/${modelPath}:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": config.geminiApiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${style}: ${text}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice }
            }
          }
        }
      })
    });

    if (!geminiResponse.ok) {
      sendJson(response, 200, {
        ok: true,
        fallback: true,
        provider: "browser-speech",
        message: `Gemini TTS unavailable (${geminiResponse.status}); use browser SpeechSynthesis fallback.`
      });
      return;
    }

    const payload = await geminiResponse.json();
    const inlineData = payload.candidates?.[0]?.content?.parts?.find((part) => part.inlineData || part.inline_data);
    const audioBase64 = inlineData?.inlineData?.data || inlineData?.inline_data?.data || "";
    const mimeType = inlineData?.inlineData?.mimeType || inlineData?.inline_data?.mime_type || "audio/pcm;rate=24000";
    if (!audioBase64) throw new Error("Gemini TTS response did not include audio data.");

    const pcm = Buffer.from(audioBase64, "base64");
    const wav = pcmToWav(pcm, sampleRateFromMime(mimeType));
    sendJson(response, 200, {
      ok: true,
      fallback: false,
      provider: "gemini-tts",
      model: config.geminiTtsModel,
      voice,
      mimeType: "audio/wav",
      audioBase64: wav.toString("base64")
    });
  } catch (error) {
    sendJson(response, 200, {
      ok: true,
      fallback: true,
      provider: "browser-speech",
      message: `${error.message || "Gemini TTS failed"}; use browser SpeechSynthesis fallback.`
    });
  }
}

function memoryIndexResponse(provider, docs, message) {
  return {
    ok: true,
    provider,
    fallback: provider !== "pinecone",
    indexed_count: docs.length,
    docs: docs.map(publicDoc),
    message
  };
}

function memorySearchResponse(provider, results, query, entityType, message = "", diagnostics = {}) {
  const fallbackReason = provider === "pinecone" ? "" : message;
  return {
    ok: true,
    provider,
    fallback: provider !== "pinecone",
    query,
    entity_type: entityType,
    count: results.length,
    results,
    message,
    diagnostics: {
      requested_top_k: diagnostics.requested_top_k,
      inline_document_count: diagnostics.inline_document_count,
      local_memory_count: diagnostics.local_memory_count,
      fallback_reason: fallbackReason
    }
  };
}

function memorySearchDiagnostics(requestedTopK, inlineDocumentCount) {
  return {
    requested_top_k: requestedTopK,
    inline_document_count: inlineDocumentCount,
    local_memory_count: memoryStore.size
  };
}

function normalizeDocs(body) {
  if (Array.isArray(body.docs)) return body.docs.map(cleanDoc).filter(Boolean);
  if (Array.isArray(body.meetings)) return buildMemoryDocs(body.meetings);
  if (body.meeting) return buildMemoryDocs([body.meeting]);
  return [];
}

function buildMemoryDocs(meetings) {
  return meetings.flatMap((meeting) => {
    const createdAt = meeting.createdAt || meeting.created_at || new Date().toISOString();
    const meetingId = meeting.id || slug(meeting.title || "meeting");
    const base = {
      meeting_id: meetingId,
      meeting_title: meeting.title || "Untitled meeting",
      created_at: createdAt
    };
    const docs = [];

    docs.push(memoryDoc({
      id: `${meetingId}:summary`,
      title: "Summary",
      text: meeting.summary || "",
      metadata: { ...base, entity_type: "summary", entity_name: "Summary", entity_title: "Summary", owners: ownerNames(meeting.people) }
    }));

    for (const chunk of meeting.chunks || []) {
      docs.push(memoryDoc({
        id: `${meetingId}:transcript_chunk:${chunk.id || chunk.index}`,
        title: `${chunk.speaker || "Transcript"} chunk`,
        text: chunk.text || "",
        metadata: {
          ...base,
          entity_type: "transcript_chunk",
          entity_name: chunk.speaker || "Transcript",
          entity_title: `${chunk.speaker || "Transcript"} chunk`,
          owners: chunk.speaker && chunk.speaker !== "Unknown" ? [chunk.speaker] : []
        }
      }));
    }

    for (const decision of meeting.decisions || []) {
      docs.push(memoryDoc({
        id: `${meetingId}:decision:${decision.id || slug(decision.title)}`,
        title: decision.title || "Decision",
        text: [decision.rationale, decision.source].filter(Boolean).join(" "),
        metadata: { ...base, entity_type: "decision", entity_name: decision.title || "Decision", entity_title: decision.title || "Decision", owners: ownerNames(decision.owners) }
      }));
    }

    for (const action of meeting.actions || []) {
      docs.push(memoryDoc({
        id: `${meetingId}:action_item:${action.id || slug(action.title)}`,
        title: action.title || "Action item",
        text: [action.title, action.ownerName || action.owner, action.dueDateText || action.due].filter(Boolean).join(" "),
        metadata: { ...base, entity_type: "action_item", entity_name: action.title || "Action item", entity_title: action.title || "Action item", owners: ownerNames(action.owners || action.ownerName || action.owner) }
      }));
    }

    for (const topic of meeting.topics || []) {
      docs.push(memoryDoc({
        id: `${meetingId}:topic_card:${topic.id || slug(topic.name || topic.title)}`,
        title: topic.name || topic.title || "Topic",
        text: [topic.name || topic.title, topic.description, meeting.summary].filter(Boolean).join(" "),
        metadata: { ...base, entity_type: "topic_card", entity_name: topic.name || topic.title || "Topic", entity_title: topic.title || topic.name || "Topic", owners: ownerNames(topic.owners) }
      }));
    }

    for (const blocker of meeting.blockers || []) {
      docs.push(memoryDoc({
        id: `${meetingId}:blocker_card:${blocker.id || slug(blocker.text)}`,
        title: blocker.title || "Blocker",
        text: [blocker.text, blocker.severity].filter(Boolean).join(" "),
        metadata: { ...base, entity_type: "blocker_card", entity_name: blocker.title || blocker.text || "Blocker", entity_title: blocker.title || blocker.text || "Blocker", owners: ownerNames(blocker.owners) }
      }));
    }

    if (meeting.diagram) {
      docs.push(memoryDoc({
        id: `${meetingId}:diagram_caption:${meeting.diagram.id || slug(meeting.diagram.title || "diagram")}`,
        title: meeting.diagram.title || "Diagram",
        text: diagramCaption(meeting),
        metadata: { ...base, entity_type: "diagram_caption", entity_name: meeting.diagram.title || "Diagram", entity_title: meeting.diagram.title || "Diagram", owners: [] }
      }));
    }

    return docs.filter((doc) => doc.text);
  });
}

function memoryDoc({ id, title, text, metadata }) {
  const doc = {
    id: `mesh:${slug(id)}`,
    title: String(title || metadata.entity_title || "Memory"),
    text: String(text || "").replace(/\s+/g, " ").trim(),
    type: metadata.entity_type,
    metadata: {
      meeting_id: String(metadata.meeting_id || ""),
      meeting_title: String(metadata.meeting_title || ""),
      entity_type: String(metadata.entity_type || "memory"),
      entity_name: String(metadata.entity_name || metadata.entity_title || title || "Memory").slice(0, 240),
      entity_title: String(metadata.entity_title || metadata.entity_name || title || "Memory").slice(0, 240),
      owners: ownerNames(metadata.owners),
      created_at: String(metadata.created_at || new Date().toISOString())
    }
  };
  return doc;
}

function cleanDoc(doc) {
  if (!doc || !doc.text) return null;
  return memoryDoc({
    id: doc.id || `${doc.meeting_id || doc.metadata?.meeting_id || "meeting"}:${doc.type || doc.entity_type || doc.metadata?.entity_type || "memory"}:${doc.title || doc.text.slice(0, 20)}`,
    title: doc.title || doc.metadata?.entity_title || "Memory",
    text: doc.text,
    metadata: {
      meeting_id: doc.meeting_id || doc.metadata?.meeting_id,
      meeting_title: doc.meeting_title || doc.metadata?.meeting_title,
      entity_type: doc.entity_type || doc.type || doc.metadata?.entity_type,
      entity_name: doc.entity_name || doc.metadata?.entity_name,
      entity_title: doc.entity_title || doc.title || doc.metadata?.entity_title,
      owners: doc.owners || doc.metadata?.owners,
      created_at: doc.created_at || doc.metadata?.created_at
    }
  });
}

function diagramCaption(meeting) {
  const nodeLabels = (meeting.diagram.nodes || []).map((node) => node.label).filter(Boolean).slice(0, 8).join(", ");
  const annotations = (meeting.diagram.annotations || []).map((annotation) => annotation.text).filter(Boolean).join(" ");
  return [meeting.diagram.title, meeting.diagramIntent?.reason, nodeLabels, annotations].filter(Boolean).join(". ");
}

function ownerNames(value) {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return [...new Set(values.map((item) => {
    if (typeof item === "string") return item;
    return item.name || item.title || item.ownerName || "";
  }).map((item) => item.trim()).filter(Boolean))];
}

function indexLocal(docs) {
  for (const doc of docs) memoryStore.set(doc.id, doc);
}

function searchLocal(query, entityType, topK, inlineDocs = []) {
  const sourceDocs = inlineDocs.length
    ? mergeDocs([...memoryStore.values()], inlineDocs)
    : [...memoryStore.values()];
  return sourceDocs
    .filter((doc) => entityType === "all" || doc.metadata.entity_type === entityType)
    .map((doc) => ({ doc, score: localScore(doc, query) }))
    .filter((item) => !query || item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((item) => publicResult(item.doc, item.score));
}

function localScore(doc, query) {
  if (!query) return 1;
  const terms = tokenize(query);
  const haystack = tokenize(`${doc.title} ${doc.text} ${doc.metadata.meeting_title} ${doc.metadata.entity_name} ${doc.metadata.owners.join(" ")}`);
  const haystackSet = new Set(haystack);
  if (!terms.length || !haystack.length) return 0;
  let score = 0;
  for (const term of terms) {
    if (haystackSet.has(term)) score += 2;
    score += haystack.filter((word) => word.includes(term) || term.includes(word)).length * 0.25;
  }
  return Number((score / terms.length).toFixed(4));
}

function tokenize(value) {
  return String(value || "").toLowerCase().match(/[a-z0-9]+/g) || [];
}

function hasPineconeConfig() {
  return Boolean(
    String(process.env.PINECONE_API_KEY || "").trim()
      && String(process.env.PINECONE_INDEX_NAME || "").trim()
      && String(process.env.GEMINI_API_KEY || "").trim()
  );
}

async function indexPinecone(docs) {
  if (!docs.length) return;
  const vectors = [];
  for (const batch of batches(docs, 32)) {
    const embeddings = await embedTexts(batch.map((doc) => `${doc.title}\n${doc.text}`));
    vectors.push(...batch.map((doc, index) => ({
      id: doc.id,
      values: embeddings[index],
      metadata: pineconeMetadata(doc)
    })));
  }

  const host = await pineconeHost();
  for (const batch of batches(vectors, 100)) {
    await pineconeRequest(host, "/vectors/upsert", {
      vectors: batch,
      namespace: "mesh-memory"
    });
  }
}

async function searchPinecone(query, entityType, topK) {
  const [vector] = await embedTexts([query]);
  const host = await pineconeHost();
  const body = {
    vector,
    topK,
    includeMetadata: true,
    namespace: "mesh-memory"
  };
  if (entityType !== "all") body.filter = { entity_type: { "$eq": entityType } };
  const payload = await pineconeRequest(host, "/query", body);
  return (payload.matches || []).map((match) => pineconeResult(match));
}

async function embedTexts(texts) {
  const model = process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001";
  const modelPath = model.startsWith("models/") ? model : `models/${model}`;
  const url = `https://generativelanguage.googleapis.com/v1beta/${modelPath}:batchEmbedContents`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": process.env.GEMINI_API_KEY
    },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: modelPath,
        content: { parts: [{ text }] },
        output_dimensionality: Number(process.env.GEMINI_EMBEDDING_DIMENSIONS || 768)
      }))
    })
  });
  if (!response.ok) throw new Error(`Gemini embedding failed with ${response.status}`);
  const payload = await response.json();
  const embeddings = payload.embeddings || [];
  if (embeddings.length !== texts.length) throw new Error("Gemini embedding count mismatch.");
  return embeddings.map((embedding) => normalizeVector(embedding.values));
}

async function pineconeHost() {
  if (pineconeHostCache) return pineconeHostCache.replace(/^https?:\/\//, "");
  const response = await fetch(`https://api.pinecone.io/indexes/${encodeURIComponent(process.env.PINECONE_INDEX_NAME)}`, {
    headers: {
      "Api-Key": process.env.PINECONE_API_KEY,
      "X-Pinecone-Api-Version": process.env.PINECONE_API_VERSION || "2025-10"
    }
  });
  if (!response.ok) throw new Error(`Pinecone describe index failed with ${response.status}`);
  const payload = await response.json();
  if (!payload.host) throw new Error("Pinecone index host missing from describe response.");
  pineconeHostCache = payload.host;
  return pineconeHostCache.replace(/^https?:\/\//, "");
}

async function pineconeRequest(host, pathname, body) {
  const response = await fetch(`https://${host}${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Api-Key": process.env.PINECONE_API_KEY,
      "X-Pinecone-Api-Version": process.env.PINECONE_API_VERSION || "2025-10"
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`Pinecone ${pathname} failed with ${response.status}`);
  return response.json();
}

function pineconeMetadata(doc) {
  return {
    ...doc.metadata,
    title: doc.title,
    text: doc.text.slice(0, 4000)
  };
}

function pineconeResult(match) {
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
      owners: ownerNames(metadata.owners),
      created_at: metadata.created_at || ""
    }
  };
}

function publicDoc(doc) {
  return {
    id: doc.id,
    title: doc.title,
    text: doc.text,
    type: doc.metadata.entity_type,
    metadata: doc.metadata
  };
}

function publicResult(doc, score) {
  return {
    ...publicDoc(doc),
    score
  };
}

function mergeDocs(existingDocs, newDocs) {
  const merged = new Map();
  for (const doc of existingDocs) merged.set(doc.id, doc);
  for (const doc of newDocs) merged.set(doc.id, doc);
  return [...merged.values()];
}

function batches(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

function slug(value) {
  return String(value || "memory")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 180) || "memory";
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeVector(values) {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  if (!norm) return values;
  return values.map((value) => value / norm);
}

function sampleRateFromMime(mimeType) {
  const match = String(mimeType || "").match(/rate=(\d+)/);
  return match ? Number(match[1]) : 24000;
}

function pcmToWav(pcm, sampleRate) {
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
