import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

export function resolveWebRoot(serviceCwd?: string): string | null {
  const candidates: string[] = [];
  const fromEnv = process.env.WEB_ROOT;
  if (fromEnv && fromEnv.trim().length > 0) {
    candidates.push(fromEnv.trim());
  }

  let cwd = process.cwd();
  if (serviceCwd && serviceCwd.length > 0) {
    cwd = serviceCwd;
  }
  candidates.push(
    path.join(cwd, "packages", "web", "dist"),
    path.join(cwd, "..", "web", "dist"),
    path.join(cwd, "web", "dist"),
    path.join(cwd, "..", "web"),
  );

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return null;
}

function mimeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mapped = MIME[ext];
  if (mapped) {
    return mapped;
  }
  return "application/octet-stream";
}

function isSafeUnderRoot(webRoot: string, candidate: string): boolean {
  const root = path.resolve(webRoot);
  const abs = path.resolve(candidate);
  const normalizeCase = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const normRoot = normalizeCase(root);
  const normAbs = normalizeCase(abs);
  if (normAbs === normRoot) {
    return true;
  }
  const prefix = normRoot.endsWith(path.sep) ? normRoot : normRoot + path.sep;
  return normAbs.startsWith(prefix);
}

function isRealPathUnderRoot(realRoot: string, targetFile: string): boolean {
  try {
    const realTarget = fs.realpathSync(targetFile);
    return isSafeUnderRoot(realRoot, realTarget);
  } catch {
    return false;
  }
}

export async function registerWebStatic(app: FastifyInstance, webRoot: string): Promise<void> {
  const realWebRoot = fs.existsSync(webRoot) ? fs.realpathSync(webRoot) : path.resolve(webRoot);

  app.setNotFoundHandler(async (request: FastifyRequest, reply: FastifyReply) => {
    const method = request.method;
    if (method !== "GET" && method !== "HEAD") {
      return reply.code(404).send({ success: false, error: "Not found" });
    }

    const rawUrlPath = (request.url.split("?")[0] ?? "/");
    let urlPath: string;
    try {
      urlPath = decodeURIComponent(rawUrlPath);
    } catch {
      return reply.code(400).send("Bad Request");
    }
    if (urlPath.includes("\0")) {
      return reply.code(400).send("Bad Request");
    }
    if (urlPath.startsWith("/api/")) {
      return reply.code(404).send({ success: false, error: "Not found" });
    }

    let relative = urlPath.replace(/^\/+/, "");
    if (relative.length === 0) {
      relative = "index.html";
    }

    let file = path.resolve(realWebRoot, relative);
    if (!isSafeUnderRoot(realWebRoot, file)) {
      return reply.code(403).send("Forbidden");
    }

    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(realWebRoot, "index.html");
    }
    if (!isRealPathUnderRoot(realWebRoot, file)) {
      return reply.code(403).send("Forbidden");
    }

    reply.type(mimeFor(file));
    return reply.send(fs.createReadStream(file));
  });

  app.log.info(`Serving web UI from ${webRoot}`);
}
