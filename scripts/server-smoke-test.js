const assert = require("assert");
const http = require("http");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");

const root = path.resolve(__dirname, "..");

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(address.port);
      });
    });
    server.on("error", reject);
  });
}

function waitForServer(child, port) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for mesh server on port ${port}`));
    }, 10000);

    function handleOutput(chunk) {
      const text = chunk.toString();
      if (text.includes(`Mesh running at http://localhost:${port}`)) {
        clearTimeout(timeout);
        child.stdout.off("data", handleOutput);
        resolve();
      }
    }

    child.stdout.on("data", handleOutput);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Mesh server exited early with code ${code}`));
    });
  });
}

function request(port, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const method = options.method || "GET";
    const body = options.body ? JSON.stringify(options.body) : "";
    const headers = { ...(options.headers || {}) };
    if (body) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      headers["Content-Length"] = Buffer.byteLength(body);
    }
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            statusCode: response.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const port = await getFreePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      GEMINI_API_KEY: " ",
      PINECONE_API_KEY: " ",
      PINECONE_INDEX_NAME: " ",
      PINECONE_HOST: " ",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
  });

  try {
    await waitForServer(child, port);

    const [health, hiddenGit, hiddenEnv] = await Promise.all([
      request(port, "/api/health"),
      request(port, "/.git/config"),
      request(port, "/.env"),
    ]);

    assert.equal(health.statusCode, 200);
    assert.equal(hiddenGit.statusCode, 403);
    assert.equal(hiddenEnv.statusCode, 403);

    const indexResponse = await request(port, "/api/memory/index", {
      method: "POST",
      body: {
        docs: [
          {
            id: "stored-doc",
            title: "Stored memory",
            text: "pricing blocker from stored memory",
            entity_type: "summary",
          },
        ],
      },
    });
    assert.equal(indexResponse.statusCode, 200);

    const searchResponse = await request(port, "/api/memory/search", {
      method: "POST",
      body: {
        query: "pricing blocker",
        topK: 7,
        docs: [
          {
            id: "inline-doc",
            title: "Inline note",
            text: "unrelated follow-up note",
            entity_type: "summary",
          },
        ],
      },
    });
    const searchPayload = JSON.parse(searchResponse.body);
    assert.equal(searchResponse.statusCode, 200);
    assert.equal(searchPayload.count, 1);
    assert.equal(searchPayload.results[0].id, "mesh:stored-doc");
    assert.equal(searchPayload.diagnostics.requested_top_k, 7);
    assert.equal(searchPayload.diagnostics.inline_document_count, 1);
    assert.equal(searchPayload.diagnostics.local_memory_count, 2);
    assert.match(searchPayload.diagnostics.fallback_reason, /Missing Pinecone or Gemini embedding credentials/);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }

  console.log("Server smoke tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
