// Family Cinema Lite: the same library.js and progress as the main page, for old iPads (iOS 9-12 Safari).
// ES5 only, on purpose: no let/const, arrow functions, template strings, modules, Map/Set, Promise, fetch,
// startsWith/includes or for...of. tests/cinema-lite.test.mjs checks this.
(function (root) {
  "use strict";

  var PROGRESS_KEY = "cinema.progress.v1"; // shared with cinema.js, so both pages remember the same spot
  var PAGE = 40;          // tiles drawn at a time; old iPads choke on 500 posters at once
  var RESUME_MIN = 20;
  var DONE_AT = 0.95;
  var KINDS = { all: "All", movie: "Movies", show: "Shows", home: "Home videos" };

  // ---- Pure helpers (exported for the tests) ----

  function parseEpisode(file) {
    var name = String(file).split("/").pop().replace(/\.[^.]+$/, "");
    var m = name.match(/\bS(\d{1,2})\s*E(\d{1,3})(?:\s*[-–]?\s*E?\d{1,3})?\b(.*)$/i);
    if (m) {
      var extra = m[3].replace(/^[\s._-]+/, "").replace(/[._]+/g, " ").replace(/^\s+|\s+$/g, "");
      var season = Number(m[1]);
      var episode = Number(m[2]);
      return { season: season, episode: episode, label: "S" + season + " · E" + episode + (extra ? " · " + extra : "") };
    }
    var folder = String(file).match(/\/Season[ ._-]*(\d{1,2})\//i);
    return { season: folder ? Number(folder[1]) : 0, episode: 0, label: name.replace(/[._]+/g, " ").replace(/^\s+|\s+$/g, "") };
  }

  function buildTitles(lib) {
    var list = (lib && lib.titles) || [];
    return list.map(function (t, id) {
      var many = t.f.length > 1;
      var episodes = t.f.map(function (file, i) {
        var e = many ? parseEpisode(file) : { season: 0, episode: 0, label: t.t };
        e.file = file;
        e.i = i;
        return e;
      });
      return { id: id, title: t.t, year: t.y || "", kind: t.k, poster: t.p || "", episodes: episodes };
    });
  }

  // Family playlists baked into library.js ({ n, f }) -> [{ name, items: [{ title, ep }] }]; unknown files dropped.
  function buildLists(lib, byFile) {
    var raw = (lib && lib.lists) || [];
    if (Object.prototype.toString.call(raw) !== "[object Array]") return [];
    var out = [];
    raw.forEach(function (l) {
      if (!l || typeof l.n !== "string" || Object.prototype.toString.call(l.f) !== "[object Array]") return;
      var items = [];
      l.f.forEach(function (f) { if (byFile[f]) items.push(byFile[f]); });
      if (items.length) out.push({ name: l.n, items: items });
    });
    return out;
  }

  function indexFiles(titles) {
    var byFile = {};
    titles.forEach(function (t) {
      t.episodes.forEach(function (e) { byFile[e.file] = { title: t, ep: e }; });
    });
    return byFile;
  }

  function seasons(title) {
    var groups = {};
    var keys = [];
    title.episodes.forEach(function (e) {
      if (!groups[e.season]) { groups[e.season] = []; keys.push(e.season); }
      groups[e.season].push(e);
    });
    keys.sort(function (a, b) { return a - b; });
    return keys.map(function (k) { return { season: k, eps: groups[k] }; });
  }

  function progressOf(p) {
    if (!p || !(p.d > 0)) return { pct: 0, done: false, started: false };
    var pct = Math.min(1, Math.max(0, p.t / p.d));
    return { pct: pct, done: pct >= DONE_AT, started: p.t >= RESUME_MIN };
  }

  function filterTitles(titles, type, q) {
    var needle = String(q || "").toLowerCase().replace(/^\s+|\s+$/g, "");
    return titles.filter(function (t) {
      if (type && type !== "all" && t.kind !== type) return false;
      return !needle || t.title.toLowerCase().indexOf(needle) !== -1;
    });
  }

  function encodePath(rel) {
    return String(rel).split("/").map(encodeURIComponent).join("/");
  }

  function mediaUrl(file) {
    return "media/" + encodePath(file);
  }

  function posterUrl(p) {
    if (!p) return "";
    return p.indexOf("media/") === 0 ? "media/" + encodePath(p.slice(6)) : encodePath(p);
  }

  function canPlay(file) {
    return /\.(mp4|m4v)$/i.test(file); // no WebM on iOS 12 Safari
  }

  function clock(sec) {
    sec = Math.floor(sec || 0);
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var mm = h && m < 10 ? "0" + m : String(m);
    return (h ? h + ":" : "") + mm + ":" + (s < 10 ? "0" + s : s);
  }

  root.CinemaLite = {
    parseEpisode: parseEpisode, buildTitles: buildTitles, buildLists: buildLists, indexFiles: indexFiles,
    seasons: seasons, progressOf: progressOf,
    filterTitles: filterTitles, encodePath: encodePath, mediaUrl: mediaUrl, posterUrl: posterUrl,
    canPlay: canPlay, clock: clock
  };

  var doc = root.document;
  if (!doc || !doc.getElementById("lite")) return; // loaded by the tests, not a page

  // ---- Page ----

  var titles = buildTitles(root.CINEMA);
  var byFile = indexFiles(titles);
  var lists = buildLists(root.CINEMA, byFile);

  var state = { type: "all", q: "", shown: PAGE };
  var playing = null;
  var lastSave = 0;

  function $(id) { return doc.getElementById(id); }

  function el(tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.appendChild(doc.createTextNode(text));
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function readProgress() {
    try {
      var p = JSON.parse(root.localStorage.getItem(PROGRESS_KEY));
      return p && typeof p === "object" ? p : {};
    } catch (e) {
      return {};
    }
  }

  function writeProgress(all) {
    try {
      root.localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
    } catch (e) {
      // Private browsing on old iOS throws here: playing still works, it just won't remember.
    }
  }

  function absUrl(rel) {
    var a = doc.createElement("a");
    a.href = rel;
    return a.href;
  }

  // Home: filters, search, continue watching, tiles.
  function drawFilters() {
    var box = $("filters");
    clear(box);
    Object.keys(KINDS).forEach(function (k) {
      var b = el("button", k === state.type ? "on" : "", KINDS[k]);
      b.type = "button";
      b.addEventListener("click", function () {
        state.type = k;
        state.shown = PAGE;
        drawFilters();
        drawGrid();
      });
      box.appendChild(b);
    });
  }

  function drawContinue() {
    var all = readProgress();
    var seen = {};
    var rows = Object.keys(all).filter(function (f) {
      var s = progressOf(all[f]);
      return byFile[f] && s.started && !s.done;
    }).sort(function (a, b) { return (all[b].at || 0) - (all[a].at || 0); }).filter(function (f) {
      var id = byFile[f].title.id;
      if (seen[id]) return false;
      seen[id] = true;
      return true;
    }).slice(0, 6);
    var list = $("continue-list");
    clear(list);
    $("continue").hidden = !rows.length;
    rows.forEach(function (f) {
      var hit = byFile[f];
      var b = el("button", "row-btn", "▶ " + itemName(hit) + " (" + clock(all[f].t) + ")");
      b.type = "button";
      b.addEventListener("click", function () { openTitle(hit.title.id, hit.ep); });
      list.appendChild(el("li")).appendChild(b);
    });
  }

  function itemName(hit) {
    return hit.title.episodes.length > 1 ? hit.title.title + " · " + hit.ep.label : hit.title.title;
  }

  function drawPlaylists() {
    var box = $("playlist-list");
    clear(box);
    $("playlists").hidden = !lists.length;
    lists.forEach(function (l, i) {
      var a = el("a", "row-btn", "▶ " + l.name + " (" + l.items.length + ")");
      a.href = "#p" + i;
      box.appendChild(el("li")).appendChild(a);
    });
  }

  // Playlist page: Play all, or start from any video and carry on down the list.
  function drawList(i) {
    var l = lists[i];
    $("plist-name").textContent = l.name + " · " + l.items.length;
    var box = $("plist-items");
    clear(box);
    var all = readProgress();
    l.items.forEach(function (hit, n) {
      var st = progressOf(all[hit.ep.file]);
      box.appendChild(epButton(hit.title, hit.ep, itemName(hit) + (st.done ? " ✓" : ""), st, l.items.slice(n + 1)));
    });
  }

  function tile(t) {
    var a = el("a", "tile");
    a.href = "#t" + t.id;
    var src = posterUrl(t.poster);
    if (src) {
      var img = el("img");
      img.alt = "";
      img.src = src;
      a.appendChild(img);
    } else {
      a.appendChild(el("span", "noposter", t.kind === "show" ? "📺" : "🎬"));
    }
    a.appendChild(el("span", "name", t.title + (t.year ? " (" + t.year + ")" : "")));
    if (t.episodes.length > 1) a.appendChild(el("span", "meta", t.episodes.length + " episodes"));
    return a;
  }

  function drawGrid() {
    var list = filterTitles(titles, state.type, state.q);
    var grid = $("grid");
    clear(grid);
    list.slice(0, state.shown).forEach(function (t) { grid.appendChild(tile(t)); });
    $("count").textContent = list.length + (list.length === 1 ? " title" : " titles");
    $("empty").hidden = list.length > 0;
    $("more").hidden = list.length <= state.shown;
  }

  // Title page: play / resume, episodes by season.
  function drawTitle(t) {
    var all = readProgress();
    var head = $("title-head");
    clear(head);
    head.appendChild(el("h2", "", t.title + (t.year ? " (" + t.year + ")" : "")));
    var box = $("episodes");
    clear(box);
    if (t.episodes.length === 1) {
      var e = t.episodes[0];
      var s = progressOf(all[e.file]);
      box.appendChild(epButton(t, e, s.started && !s.done ? "▶ Resume at " + clock(all[e.file].t) : "▶ Play", s));
      return;
    }
    seasons(t).forEach(function (g) {
      box.appendChild(el("h3", "", g.season ? "Season " + g.season : "Episodes"));
      g.eps.forEach(function (e) {
        var st = progressOf(all[e.file]);
        var mark = st.done ? " ✓" : st.started ? " (" + Math.round(st.pct * 100) + "%)" : "";
        box.appendChild(epButton(t, e, e.label + mark, st));
      });
    });
  }

  function epButton(t, e, text, st, queue) {
    var wrap = el("div", "ep" + (st.done ? " done" : ""));
    if (canPlay(e.file)) {
      var b = el("button", "row-btn", text);
      b.type = "button";
      b.addEventListener("click", function () { play(t, e, queue); });
      wrap.appendChild(b);
    } else {
      // MKV and friends: Safari can't play them; hand over to VLC.
      var a = el("a", "row-btn", text + " — open in VLC");
      a.href = "vlc://" + absUrl(mediaUrl(e.file));
      wrap.appendChild(a);
    }
    return wrap;
  }

  // Player: an inline <video> (no <dialog> on old Safari), resumes and saves to the shared progress.
  var video = $("video");

  // What plays next: the playlist's next playable video, else the show's next episode.
  function nextUp() {
    if (!playing) return null;
    if (playing.queue) {
      for (var i = 0; i < playing.queue.length; i++) {
        if (canPlay(playing.queue[i].ep.file)) return { title: playing.queue[i].title, ep: playing.queue[i].ep, queue: playing.queue.slice(i + 1) };
      }
      return null;
    }
    var n = playing.title.episodes[playing.ep.i + 1];
    return n && canPlay(n.file) ? { title: playing.title, ep: n, queue: null } : null;
  }

  function play(t, e, queue) {
    saveProgress(true);
    playing = { title: t, ep: e, queue: queue || null };
    var saved = readProgress()[e.file];
    var s = progressOf(saved);
    $("now").textContent = t.episodes.length > 1 ? t.title + " · " + e.label : t.title;
    $("player").hidden = false;
    $("next").hidden = true;
    video.src = mediaUrl(e.file);
    var resume = function () {
      video.removeEventListener("loadedmetadata", resume);
      if (s.started && !s.done) {
        try { video.currentTime = saved.t; } catch (err) { /* old Safari: starts from the top */ }
      }
    };
    video.addEventListener("loadedmetadata", resume);
    video.load();
    var p = video.play();
    if (p && p.then) p.then(null, function () { /* needs a tap on play: the controls are there */ });
    root.scrollTo(0, 0);
  }

  function saveProgress(force) {
    if (!playing || !(video.duration > 0) || !isFinite(video.duration)) return;
    var now = Date.now();
    if (!force && now - lastSave < 5000) return;
    lastSave = now;
    var all = readProgress();
    all[playing.ep.file] = { t: Math.floor(video.currentTime), d: Math.floor(video.duration), at: now };
    writeProgress(all);
  }

  function stop() {
    saveProgress(true);
    video.pause();
    video.removeAttribute("src");
    video.load();
    playing = null;
    $("player").hidden = true;
  }

  video.addEventListener("timeupdate", function () { saveProgress(false); });
  video.addEventListener("pause", function () { saveProgress(true); });
  video.addEventListener("ended", function () {
    saveProgress(true);
    var n = nextUp();
    redraw();
    if (!n) return;
    $("next").hidden = false;
    $("next-name").textContent = n.queue ? itemName(n) : n.ep.label;
  });
  $("next").addEventListener("click", function () {
    var n = nextUp();
    if (n) play(n.title, n.ep, n.queue);
  });
  $("stop").addEventListener("click", function () {
    stop();
    redraw();
  });

  // Redraw the title or playlist page that is open, so ticks and % stay current.
  function redraw() {
    var m = /^#([tp])(\d+)$/.exec(location.hash);
    if (m && m[1] === "t" && titles[Number(m[2])]) drawTitle(titles[Number(m[2])]);
    if (m && m[1] === "p" && lists[Number(m[2])]) drawList(Number(m[2]));
  }

  // Routing: "" = home, "#t12" = title 12, "#p0" = playlist 0.
  function openTitle(id, ep) {
    if (location.hash !== "#t" + id) location.hash = "#t" + id;
    else route();
    if (ep && canPlay(ep.file)) play(titles[id], ep);
  }

  function route() {
    var m = /^#t(\d+)$/.exec(location.hash);
    var t = m && titles[Number(m[1])];
    var pm = /^#p(\d+)$/.exec(location.hash);
    var pi = pm && lists[Number(pm[1])] ? Number(pm[1]) : -1;
    $("home").hidden = !!t || pi >= 0;
    $("title").hidden = !t;
    $("plist").hidden = pi < 0;
    if (t) {
      drawTitle(t);
      root.scrollTo(0, 0);
    } else if (pi >= 0) {
      drawList(pi);
      root.scrollTo(0, 0);
    } else {
      if (playing) stop();
      drawPlaylists();
      drawContinue();
      drawGrid();
    }
  }

  var timer = null;
  $("q").addEventListener("input", function () {
    clearTimeout(timer);
    var input = this;
    timer = setTimeout(function () {
      state.q = input.value;
      state.shown = PAGE;
      drawGrid();
    }, 250);
  });
  $("more").addEventListener("click", function () {
    state.shown += PAGE;
    drawGrid();
  });
  $("back").addEventListener("click", function () {
    if (playing) stop();
    location.hash = "";
  });
  $("plist-back").addEventListener("click", function () {
    if (playing) stop();
    location.hash = "";
  });
  $("plist-play").addEventListener("click", function () {
    var m = /^#p(\d+)$/.exec(location.hash);
    var l = m && lists[Number(m[1])];
    if (!l) return;
    for (var i = 0; i < l.items.length; i++) {
      if (canPlay(l.items[i].ep.file)) return play(l.items[i].title, l.items[i].ep, l.items.slice(i + 1));
    }
    root.location.href = "vlc://" + absUrl(mediaUrl(l.items[0].ep.file)); // nothing Safari can play: VLC takes the first
  });
  root.addEventListener("hashchange", route);
  root.addEventListener("pagehide", function () { saveProgress(true); });

  $("generated").textContent = (root.CINEMA && root.CINEMA.generated) || "";
  drawFilters();
  route();
})(this);
