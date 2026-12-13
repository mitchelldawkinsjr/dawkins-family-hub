#!/usr/bin/env node
/**
 * WS5: reuse Jellyfin's artwork for the cinema page. Reads a COPY of jellyfin.db (never the live one),
 * maps each poster to the drive path build-cinema.mjs uses, and copies small posters next to the page.
 *
 *   node scripts/export-jellyfin-posters.mjs --db jellyfin.db --list > files.txt   # paths under Jellyfin's /config
 *   rsync -a --files-from=files.txt t470:/srv/appdata/jellyfin/ ./jf-config/
 *   node scripts/export-jellyfin-posters.mjs --db jellyfin.db --src ./jf-config --out dist/cinema
 *   node scripts/build-cinema.mjs ... --out dist/cinema --posters dist/cinema/posters.json
 */
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const PRIMARY = 0; // Jellyfin ImageType.Primary

/** Jellyfin rows -> [{ rel, src, name, title, year }]: rel is the drive path build-cinema uses, src is under /config. */
export function mapRows(rows, { mediaPrefix, library }) {
  const out = [];
  for (const r of rows) {
    if (!r.ItemPath?.startsWith(mediaPrefix) || !r.ImagePath?.startsWith("/config/")) continue;
    if (r.ImagePath.includes("..")) continue;
    const id = r.ItemId?.replace(/[^0-9a-f-]/gi, "");
    if (!id) continue;
    const rel = (library ? `${library}/` : "") + r.ItemPath.slice(mediaPrefix.length).replace(/\/+$/, "");
    out.push({ rel, src: r.ImagePath.slice("/config/".length), name: `${id}.jpg`,
      title: r.Name ?? "", year: r.ProductionYear ? String(r.ProductionYear) : "" });
  }
  return out;
}

function queryRows(db) {
  const sql = `select b.Id as ItemId, b.Path as ItemPath, i.Path as ImagePath, b.Name, b.ProductionYear
    from BaseItemImageInfos i join BaseItems b on b.Id = i.ItemId
    where i.ImageType = ${PRIMARY} and b.Path is not null
      and b.Type not in ('MediaBrowser.Controller.Entities.TV.Episode', 'MediaBrowser.Controller.Entities.TV.Season')`; // page shows one poster per show
  // immutable=1: read the copy as-is, never write or create journal files.
  const json = execFileSync("sqlite3", ["-json", `file:${db}?immutable=1`, sql], { maxBuffer: 256 << 20 }).toString();
  return json.trim() ? JSON.parse(json) : [];
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: "string" }, src: { type: "string" }, out: { type: "string" }, list: { type: "boolean" },
      "media-prefix": { type: "string", default: "/media-t480v2/" },
      library: { type: "string", default: "jellyfin-media" },
      size: { type: "string", default: "300" },
    },
  });
  if (!values.db || (!values.list && (!values.src || !values.out))) {
    console.error("usage: export-jellyfin-posters.mjs --db <copy of jellyfin.db> (--list | --src <dir> --out <page dir>)");
    process.exit(2);
  }
  const items = mapRows(queryRows(values.db), { mediaPrefix: values["media-prefix"], library: values.library });
  if (values.list) return void console.log([...new Set(items.map((i) => i.src))].join("\n"));

  const dir = join(values.out, "posters");
  await mkdir(dir, { recursive: true });
  // shortcut: shrinks with macOS `sips` when present, else copies full size; add another resizer if built off macOS.
  const sips = existsSync("/usr/bin/sips");
  const map = {};
  let missing = 0;
  for (const it of items) {
    const from = join(values.src, it.src);
    if (!existsSync(from)) { missing++; continue; }
    const to = join(dir, it.name);
    if (!existsSync(to)) {
      if (sips) execFileSync("/usr/bin/sips", ["-Z", values.size, "-s", "format", "jpeg", from, "--out", to], { stdio: "ignore" });
      else await copyFile(from, to);
    }
    map[it.rel] = { poster: `posters/${it.name}`, title: it.title, year: it.year };
  }
  await writeFile(join(values.out, "posters.json"), JSON.stringify(map, null, 1));
  console.log(`Wrote ${Object.keys(map).length} posters (${missing} missing) to ${dir}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
