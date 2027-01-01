// Downloads every game data file before the game starts and keeps it in this browser (a private folder of the site), so
// later visits skip it and play never waits for the network. Without room for it, the game fetches data as it needs it.
(() => {
  const files = window.portDataFiles, version = window.portDataVersion, kept = new Map(), L = window.PortLoader;
  Module.uewStored = name => kept.get(name);
  const names = Object.keys(files), total = names.reduce((a, n) => a + files[n], 0);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const run = async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [n, h] of root.entries()) if (/^game-data-/.test(n) && n !== "game-data-" + version) await root.removeEntry(n, { recursive: true }).catch(() => {});
    const dir = await root.getDirectoryHandle("game-data-" + version, { create: true });
    const todo = [];
    let have = 0;
    for (const n of names) {
      const f = await dir.getFileHandle(n).then(h => h.getFile()).catch(() => null);
      if (f && f.size === files[n]) { kept.set(n, f); have += f.size; } else todo.push(n);
    }
    const est = await navigator.storage.estimate();
    if (est.quota - est.usage < total - have + (64 << 20)) throw new Error("not enough browser storage");
    L.assetTotal(total); L.assetProgress(have);
    // one request into buf at a place; the site keeps data over 1 MB as 1 MB slices (window.uewSlices), locally files are whole
    const pull = async (url, buf, at, size, old) => {
      for (let attempt = 0; ; attempt++) {
        let got = 0;
        try {
          const hit = old && await old.match(url).catch(() => null);   // left by the port's earlier version
          const r = hit || await fetch(url + "?v=" + version, { cache: "no-store" });
          if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
          const rd = r.body.getReader();
          for (;;) {
            let timer;
            const { done, value } = await Promise.race([rd.read(), new Promise((_, no) => { timer = setTimeout(() => { no(new Error("download stalled")); rd.cancel().catch(() => {}); }, 30000); })]).finally(() => clearTimeout(timer));
            if (done) break;
            if (got + value.length > size) { rd.cancel().catch(() => {}); throw new Error(url + " is longer than expected"); }
            buf.set(value, at + got); got += value.length; L.assetProgress(value.length);
          }
          if (got !== size) throw new Error(url + " has " + got + " bytes, not " + size);
          return;
        } catch (e) {
          L.assetProgress(-got); old = null;
          if (attempt >= 5) throw e;
          await wait(500 << attempt);
        }
      }
    };
    const SLICE = 1 << 20, sliced = window.uewSlices || {};
    const old = window.uewSlices && window.caches ? await caches.keys().then(k => k.find(x => /^finals-week-/.test(x))).then(k => k && caches.open(k)).catch(() => null) : null;
    const one = async n => {
      const size = files[n], buf = new Uint8Array(size);   // stored in one write: many small ones are far slower
      if (sliced[n]) {
        let k = 0;
        await Promise.all([0, 1, 2, 3].map(async () => { while (k * SLICE < size) { const at = k++ * SLICE; await pull("data/" + n + "~" + at / SLICE, buf, at, Math.min(SLICE, size - at), old); } }));
      } else await pull("data/" + n, buf, 0, size, null);
      const h = await dir.getFileHandle(n, { create: true }), out = await h.createWritable();
      try { await out.write(buf); await out.close(); } catch (e) { await out.abort().catch(() => {}); throw e; }
      kept.set(n, await h.getFile());
    };
    let failed = null;
    await Promise.all([0, 1, 2].map(async () => { while (todo.length && !failed) await one(todo.shift()).catch(e => { failed = e; }); }));
    if (failed) throw failed;
    if (window.caches) caches.keys().then(ks => ks.forEach(k => { if (/^finals-week-/.test(k)) caches.delete(k); })).catch(() => {});
    console.log(`[data] ${names.length} files, ${total >> 20} MB ready (${have >> 20} MB were already here)`);
  };
  const ready = run().catch(e => { console.log("[data] the game will download data while it runs: " + e.message); L.assetTotal(L.state.assetBytes); if (window.uewFetchAhead) uewFetchAhead(); });
  Module.uewStoredReady = ready;
  (Module.preRun = Module.preRun || []).push(() => { addRunDependency("port-data"); ready.then(() => removeRunDependency("port-data")); });
})();
