const fs = require("fs");
const path = require("path");

loadDotEnv(path.join(__dirname, "..", ".env"));

const geminiModel = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const geminiApiBase = process.env.GEMINI_API_BASE || "https://generativelanguage.googleapis.com";

module.exports = {
  geminiApiKey: process.env.GEMINI_API_KEY || "",
  geminiModel,
  geminiApiBase,
  geminiTtsModel: process.env.GEMINI_TTS_MODEL || "gemini-3.1-flash-tts-preview",
  geminiTtsVoice: process.env.GEMINI_TTS_VOICE || "Kore",
  geminiTimeoutMs: Number(process.env.GEMINI_TIMEOUT_MS || 25000),
  maxRequestBytes: Number(process.env.MAX_EXTRACT_BYTES || 1_000_000)
};

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    const rawValue = trimmed.slice(separator + 1).trim();
    if (!key || process.env[key] !== undefined) continue;
    process.env[key] = rawValue.replace(/^["']|["']$/g, "");
  }
}
