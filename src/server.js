import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { handler } from "./core.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "..", "public");
const PORT = Number(process.env.PORT || 3000);
const LOCALSTACK_ENDPOINT = process.env.LOCALSTACK_ENDPOINT || "http://localhost:4566";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function serveStatic(pathname, res) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.resolve(publicDir, rel);
  if (!filePath.startsWith(publicDir + path.sep) && filePath !== path.join(publicDir, "index.html")) {
    return false;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "content-type": MIME_TYPES[ext] || "application/octet-stream",
    "cache-control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://localhost:${PORT}`);

  if (
    url.pathname === "/status" ||
    url.pathname === "/draw" ||
    url.pathname === "/reveal" ||
    url.pathname === "/dropout"
  ) {
    const body = req.method === "POST" ? await readBody(req) : undefined;
    const event = {
      httpMethod: req.method,
      path: url.pathname,
      rawPath: url.pathname,
      requestContext: { http: { method: req.method } },
      queryStringParameters: Object.fromEntries(url.searchParams.entries()),
      body,
    };
    const result = await handler(event);
    res.writeHead(result.statusCode, {
      ...result.headers,
      "access-control-allow-origin": "*",
    });
    res.end(result.body);
    return;
  }

  if (serveStatic(url.pathname, res)) {
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(PORT, () => {
  console.log(`Secret Santa, Sorted running at http://localhost:${PORT}`);
  console.log(`LocalStack endpoint configured: ${LOCALSTACK_ENDPOINT}`);
  console.log("API routes: POST /draw, GET /reveal, POST /dropout");
});
