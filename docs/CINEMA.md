# Family Cinema page (WS5)

A static page that lists every movie and show on the USB drive. Movies are one tile each; a series
is one tile that opens a show page (episodes grouped by season, per-episode progress, back button).
It has a Continue watching row, family playlists (made with the library, see below), your own playlists, filters (movies / shows / home videos, a show picker),
search that also finds single episodes, auto-play of the next episode (8 s "Up next" with Cancel)
and a 🎲 Surprise me button (random pick from what's showing; on a show page, a random episode).
Progress and your own playlists live in each browser's localStorage only: nothing is saved on the router.
Three ways to watch:

- **▶ Play** in the page's player (MP4/M4V/WebM only; the router cannot transcode MKV/HEVC, so other files open in VLC).
- **VLC** (`vlc://` link, VLC app on the tablet/phone).
- **Kodi / SMB** (`smb://192.168.8.1/Movies/...`, the read-only anonymous Samba share).

No runtime code runs on the router: the list is built at home and the router only serves files.

## 1. Build the page (at home, drive reachable)

```sh
mount_smbfs -o rdonly //guest:@192.168.8.1/Movies /tmp/movies     # or plug the drive in
node scripts/build-cinema.mjs --root /tmp/movies --out dist/cinema --thumbs
```

Writes `index.html`, `library.js` (the titles), and `cinema.js`, `cinema-core.js`, `cinema.css`
copied from `web/cinema/` with cache tags. Default library folder `jellyfin-media`. Media links are
page-relative (`media/...`), and the VLC / SMB links use the address the page was opened from.
`--thumbs` grabs a frame with ffmpeg (on this machine, never the router) for titles with no
poster, into `dist/cinema/posters/`. Re-run after adding films.

**Posters and clean titles from Jellyfin (T470).** The script reads a copy of the database, never
the live one. It keeps one ~25 KB poster per movie or show, about 11 MB in total:

```sh
scp t470-ts:/srv/appdata/jellyfin/data/jellyfin.db /tmp/jf.db
node scripts/export-jellyfin-posters.mjs --db /tmp/jf.db --list > /tmp/jf-files.txt
rsync -a --files-from=/tmp/jf-files.txt t470-ts:/srv/appdata/jellyfin/ /tmp/jf-config/
node scripts/export-jellyfin-posters.mjs --db /tmp/jf.db --src /tmp/jf-config --out dist/cinema
node scripts/build-cinema.mjs --root /tmp/movies --out dist/cinema --posters dist/cinema/posters.json --thumbs
```

Copy `dist/cinema/posters/` with the page files in step 3. Shrinking the posters uses macOS `sips`;
on other systems they are copied at full size.

**Rebuild without the drive.** To change only the page, playlists or blocklist, rebuild from the
library.js already on the router; blocked folders are dropped again and posters are kept:

```sh
scp -O root@192.168.8.1:/www/cinema/library.js /tmp/old-library.js
node scripts/build-cinema.mjs --from /tmp/old-library.js --out dist/cinema
```

## Family playlists

`data/cinema-playlists.json` lists playlists that every device sees (the full page shows them as
chips on Home and at the top of Playlists; the lite page lists them above the library). They are
baked into `library.js` by every build, so a rebuild keeps them. Each item is either a title (all
its episodes, in order; add ` (2016)` to pick one year) or a drive folder or file with a `/`
(everything under it):

```json
{ "playlists": [
  { "name": "Family movie night", "items": ["Moana (2016)", "Encanto"] },
  { "name": "Our videos", "items": ["jellyfin-media/home-videos/Some folder"] }
] }
```

The build prints how many videos each list got and warns about items that matched nothing. Blocked
folders can never get into a playlist. This repo is public, so keep family names and private folder
names out of it: put such lists in a file kept off git and add it with `--playlists <file>`
(repeatable; added to the repo's lists).

## 2. Test before installing (dev machine on the Beryl Wi-Fi)

```sh
node scripts/serve-cinema.mjs --page dist/cinema --root /tmp/movies --host <mac-ip>
```

Open `http://<mac-ip>:8090/` on the tablet. LAN clients only, read-only, GET/HEAD only.

## 3. Install on the router (owner only, not verified yet)

Agents do not change the live router. These steps assume GL.iNet 4.x serves `/www` with nginx
and mounts USB at `/tmp/mountd/disk1_part1`; **check both first** and stop if either differs:

```sh
ssh root@192.168.8.1 'ls /www; mount | grep mountd; grep -rn "root /www" /etc/nginx'
```

Then:

```sh
ssh root@192.168.8.1 'mkdir -p /www/cinema && ln -sfn /tmp/mountd/disk1_part1 /www/cinema/media'
scp -O -r dist/cinema/index.html dist/cinema/library.js dist/cinema/cinema.js dist/cinema/cinema-core.js \
  dist/cinema/cinema.css dist/cinema/lite.html dist/cinema/lite.js dist/cinema/lite.css dist/cinema/posters \
  root@192.168.8.1:/www/cinema/
```

Open `http://192.168.8.1/cinema/`. Check that the page works offline (WAN unplugged), that it is
not reachable from the WAN side, and that MP4 seeking works.
**Rollback:** `ssh root@192.168.8.1 'rm -rf /www/cinema'` (removes only the page and the link, never the drive's files).

Firmware upgrades may wipe `/www/cinema`; re-run step 3 after upgrading.
