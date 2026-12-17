import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DataStore } from "./src/dataStore.js";
import { TOOL_DEFINITIONS, executeTool } from "./src/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.join(__dirname, "data");
const DEFAULT_ACTION_LOG = path.join(__dirname, "actions_log.jsonl");

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload, "utf-8"),
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Request body must be valid UTF-8 JSON."));
      }
    });
    req.on("error", reject);
  });
}

export function createAppServer({
  dataDir = DEFAULT_DATA_DIR,
  actionLogPath = DEFAULT_ACTION_LOG,
} = {}) {
  const store = new DataStore(dataDir, actionLogPath);
  if (!fs.existsSync(store.actionLogPath)) {
    fs.writeFileSync(store.actionLogPath, "", "utf-8");
  }

  const server = http.createServer(async (req, res) => {
    const urlPath = new URL(req.url || "/", "http://localhost").pathname.replace(/\/+$/, "") || "/";

    if (req.method === "GET" && urlPath === "/tools") {
      sendJson(res, 200, { tools: TOOL_DEFINITIONS });
      return;
    }

    if (req.method === "GET" && urlPath === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && urlPath === "/reset") {
      store.reload({ clearActionLog: true });
      sendJson(res, 200, { ok: true, data: { reset: true } });
      return;
    }

    if (req.method === "POST" && urlPath.startsWith("/tools/")) {
      const toolName = urlPath.slice("/tools/".length);
      if (!toolName || toolName.includes("/")) {
        sendJson(res, 404, {
          ok: false,
          error: { code: "not_found", message: `Unknown tool path '${urlPath}'.` },
        });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          error: { code: "invalid_request", message: err.message },
        });
        return;
      }

      const result = executeTool(store, toolName, body);
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error: { code: "not_found", message: `Unknown path '${urlPath}'.` },
    });
  });

  return { server, store };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const host = process.env.HOST || "0.0.0.0";
  const port = Number(process.env.PORT || 8000);
  const { server } = createAppServer();
  server.listen(port, host, () => {
    console.log(`Alcovia tool server listening on http://${host}:${port}`);
  });
}
