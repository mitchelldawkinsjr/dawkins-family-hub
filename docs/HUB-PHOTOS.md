# Planner photos

Snap the ship's daily planner (or any page) and keep it on the router's hard drive, with no internet.

- **Hub page:** More → Planner photos (`#photos`). Pick the day, tap **Add photo**, and the photo goes to the router. Photos show below, grouped by day.
- **Router script:** `web/cgi-bin/hub-photo`, a POSIX sh script. nginx already sends `/cgi-bin/` to fcgiwrap, so there is no nginx change, no reload, no Node and nothing to install.
- **Where photos go:** `cruise-photos/` on the mounted hard drive (`/tmp/mountd/<drive>/cruise-photos`). Names are picked by the router: `day4-YYYYMMDD-HHMMSS-PID.jpg`.
- **No hard drive:** nothing is saved anywhere (not to RAM or flash). The page says the drive isn't plugged in.
- **Read-only drive:** when the kernel finds a file system error it makes the drive read-only. Uploads are refused (`read-only`), photos already saved still show, and the page says to run First Aid in Disk Utility.
- **Access:** anyone on the router's Wi-Fi can add and see photos. Being on the network is the access.
- **Limits:** JPEG or PNG only (checked by the file's first bytes), 25 MB each, days 1 to 14. iPhone Safari sends HEIC photos as JPEG through the file picker.

## Putting it on the router

Back up first, then copy (from a Mac on the router's network, on Mitchell's ask):

```sh
B=/root/hub-backup-$(date +%Y%m%d)-photos
ssh root@192.168.8.1 "mkdir -p $B && cp -p /www/hub/index.html /www/hub/hub.js /www/hub/hub.css $B/"
scp -O web/hub/index.html web/hub/hub.js web/hub/hub.css web/hub/photos.js root@192.168.8.1:/www/hub/
scp -O web/cgi-bin/hub-photo root@192.168.8.1:/www/cgi-bin/hub-photo
ssh root@192.168.8.1 'chmod 755 /www/cgi-bin/hub-photo'
```

Check: `curl -s 'http://192.168.8.1/cgi-bin/hub-photo?list'` answers JSON (`"drive":false` until the drive is plugged in; `"drive":true` as soon as it is, even before the first photo; `"readOnly":true` if the kernel made it read-only).
