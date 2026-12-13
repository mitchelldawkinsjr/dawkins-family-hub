#!/usr/bin/env node
/**
 * WS5 test harness: serve the generated cinema page and the read-only drive
 * from a dev machine so tablets on the travel LAN can try it before the router install.
 * Not the router entry point (the router serves the same files statically).
 *
 * Usage: node scripts/serve-cinema.mjs --page <dir with index.html> --root <share mount> --host <LAN ip> [--port 8090]
 * Safety: LAN clients only, GET/HEAD only, paths confined to --root, no directory listing.
 */
import http from "node:http";
import { createReadStream } from "node:fs";
import { stat, readFile } from "node:fs/promises";
import { resolve, sep, extname } from "node:path";
import { parseArgs } from "node:util";
import { isLanAddress, normalizeRemoteAddress } from "../server/net.js";

const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".jpg": "image/jpeg", ".png": "image/png", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8" };
// The page's own files next to index.html (written by build-cinema.mjs); nothing else in pageDir is served.
const PAGE_FILES = new Set(["/library.js", "/cinema.js", "/cinema-core.js", "/cinema.css", "/lite.html", "/lite.js", "/lite.css"]);

/** Map a /media/... URL path to a file under root, or null if it escapes root. */
export function mediaPath(root, urlPath, prefix = "/media/") {
  let rel;
  try {
    rel = decodeURIComponent(urlPath.slice(prefix.length));
  } catch {
    return null;
  }
  if (rel.includes("\0")) return null;
  const base = resolve(root);
  const abs = resolve(base, rel);
  return abs.startsWith(base + sep) ? abs : null;
}

/** "bytes=a-b" -> {start,end} within size, or null when absent/unsatisfiable. */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2])) return null;
  let start = m[1] ? Number(m[1]) : size - Number(m[2]);
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  return start <= end ? { start, end } : null;
}

export function createCinemaServer({ pageDir, root }) {
  return http.createServer(async (req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    if (!isLanAddress(normalizeRemoteAddress(req.socket.remoteAddress))) return void res.writeHead(403).end();
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();
    const path = new URL(req.url, "http://x").pathname;
    try {
      if (path === "/" || path === "/index.html") {
        const html = await readFile(resolve(pageDir, "index.html"));
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return void res.end(req.method === "HEAD" ? undefined : html);
      }
      const abs = PAGE_FILES.has(path) ? resolve(pageDir, path.slice(1))
        : path.startsWith("/media/") ? mediaPath(root, path)
        : path.startsWith("/posters/") && mediaPath(resolve(pageDir, "posters"), path, "/posters/");
      if (!abs) return void res.writeHead(404).end();
      const info = await stat(abs);
      if (!info.isFile()) return void res.writeHead(404).end();
      const type = TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream";
      const range = req.headers.range && parseRange(req.headers.range, info.size);
      if (req.headers.range && !range) {
        return void res.writeHead(416, { "content-range": `bytes */${info.size}` }).end();
      }
      const { start, end } = range ?? { start: 0, end: info.size - 1 };
      res.writeHead(range ? 206 : 200, {
        "content-type": type,
        "accept-ranges": "bytes",
        "content-length": end - start + 1,
        ...(range && { "content-range": `bytes ${start}-${end}/${info.size}` }),
      });
      if (req.method === "HEAD") return void res.end();
      createReadStream(abs, { start, end }).on("error", () => res.destroy()).pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: { page: { type: "string" }, root: { type: "string" }, host: { type: "string" }, port: { type: "string", default: "8090" } },
  });
  if (!values.page || !values.root || !values.host) {
    console.error("usage: serve-cinema.mjs --page <dir> --root <share mount> --host <LAN ip> [--port 8090]");
    process.exit(2);
  }
  if (!isLanAddress(values.host)) { // also refuses 0.0.0.0 and ::
    console.error("refusing to bind a non-LAN or unspecified host");
    process.exit(2);
  }
  createCinemaServer({ pageDir: values.page, root: values.root })
    .listen(Number(values.port), values.host, () => console.log(`Cinema test page: http://${values.host}:${values.port}/`));
}
