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

function request(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method: "GET",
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
    req.end();
  });
}

async function main() {
  const port = await getFreePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...process.env, PORT: String(port) },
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
