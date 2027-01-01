// The virtual LAN: UDP between the game's own sockets on different pages. Each page takes an address in 10.0.0.0/8; the
// runtime (hle_net.c) hands datagrams for that range, or for the broadcast address, to send(), and the room relay (a
// Cloudflare Durable Object, relay/lan) passes them on. Pages in the same room see each other as machines on one LAN.
// ?lanlog=1 prints the first packets each way. ?room=NAME picks a private room, ?lan=URL the relay (?lan=0 turns it off); the page's default is Module.uewLanUrl.
(() => {
  const q = new URLSearchParams(location.search);
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const url = q.get("lan") ?? Module.uewLanUrl ?? (local ? "ws://127.0.0.1:8787" : "");
  const room = (q.get("room") || "public").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 64) || "public";
  const r = crypto.getRandomValues(new Uint8Array(3));
  // the last byte stays in 1..254: neither a network nor a broadcast address
  const ip = ((10 << 24) | (r[0] << 16) | (r[1] << 8) | (1 + (r[2] % 254))) >>> 0;
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const HEAD = 10, MAXBATCH = 16000, MAXBUF = 1 << 18;
  const stats = { sent: 0, received: 0, dropped: 0, overflow: 0, opens: 0, bytesOut: 0, bytesIn: 0 };
  let ws = null, open = false, retry = 500, batch = [], size = 0, timer = 0;

  let logs = q.get("lanlog") ? 80 : 0;
  const note = (way, a, sp, dp, d) => {
    if (logs-- <= 0) return;
    const hex = Array.from(d.subarray(0, 48), b => b.toString(16).padStart(2, "0")).join(""), txt = Array.from(d, b => b > 31 && b < 127 ? String.fromCharCode(b) : ".").join("");
    console.log(`[lan] ${way} 10.${(a >> 16) & 255}.${(a >> 8) & 255}.${a & 255} ports ${sp}>${dp} ${d.length} bytes ${hex} | ${txt.slice(0, 700)}`);
  };

  function flush() {
    clearTimeout(timer); timer = 0;
    if (!size) return;
    const out = new Uint8Array(size);
    let o = 0;
    for (const f of batch) { out.set(f, o); o += f.length; }
    batch = []; size = 0;
    // UDP semantics: what a slow link can't carry is dropped rather than delivered seconds late
    if (open && ws.bufferedAmount < MAXBUF) ws.send(out); else stats.dropped++;
  }
  function send(data, sport, dst, dport) {
    if (!url) return;
    if (logs > 0) note("out", dst, sport, dport, data);
    const f = new Uint8Array(HEAD + data.length), v = new DataView(f.buffer);
    v.setUint32(0, dst); v.setUint16(4, sport); v.setUint16(6, dport); v.setUint16(8, data.length);
    f.set(data, HEAD);
    if (size + f.length > MAXBATCH) flush();
    batch.push(f); size += f.length; stats.sent++; stats.bytesOut += data.length;
    if (document.hidden) flush();               // timers of a hidden page run once a second
    else if (!timer) timer = setTimeout(flush, 3);
  }
  function receive(buf) {
    if (!Module._uew_lan_slot || !Module.uewHeapU8) return;
    const d = new Uint8Array(buf), v = new DataView(buf);
    for (let o = 0; o + HEAD <= d.length;) {
      const n = v.getUint16(o + 8);
      if (o + HEAD + n > d.length) return;
      if (logs > 0) note("in", v.getUint32(o), v.getUint16(o + 4), v.getUint16(o + 6), d.subarray(o + HEAD, o + HEAD + n));
      const p = n <= 2048 ? Module._uew_lan_slot() >>> 0 : 0;
      if (p) {
        Module.uewHeapU8().set(d.subarray(o + HEAD, o + HEAD + n), p);
        Module._uew_lan_commit(v.getUint32(o), v.getUint16(o + 4), v.getUint16(o + 6), n);
        stats.received++; stats.bytesIn += n;
      } else stats.overflow++;
      o += HEAD + n;
    }
  }
  function connect() {
    ws = new WebSocket(`${url.replace(/^http/, "ws").replace(/\/$/, "")}/v1/lan/${room}?ip=${ip}&key=${key}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { open = true; retry = 500; stats.opens++; console.log(`[lan] joined room "${room}" as 10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}`); };
    ws.onmessage = e => { if (typeof e.data !== "string") receive(e.data); };
    ws.onclose = e => {
      if (open || !stats.opens) console.log(`[lan] ${open ? "connection lost" : "relay not reachable"} (${e.code} ${e.reason})`);
      open = false;
      setTimeout(connect, retry); retry = Math.min(retry * 2, 10000);
    };
  }
  Module.uewLan = { ip, room, url, send, stats, get open() { return open; } };
  if (url && url !== "0") { connect(); setInterval(() => { if (open) ws.send("ping"); }, 25000); }
})();
