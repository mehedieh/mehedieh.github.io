/* GitPocket core: a small ZIP reader (no library — uses the browser's
   DecompressionStream), git blob hashing, and "smart placement" that works
   out where each file in a ZIP belongs in the repository. */
(function (root) {
  "use strict";

  /* ───────── ZIP reader ───────── */
  async function inflateRaw(data) {
    if (typeof DecompressionStream === "undefined")
      throw new Error("This browser can't unzip files. Update Chrome or Safari and try again.");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZip(fileOrBuffer) {
    const buf = fileOrBuffer instanceof Uint8Array ? fileOrBuffer
      : new Uint8Array(fileOrBuffer.arrayBuffer ? await fileOrBuffer.arrayBuffer() : fileOrBuffer);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("That file is not a ZIP (or it is damaged).");
    let count = dv.getUint16(eocd + 10, true), cdOff = dv.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOff === 0xffffffff) {                       // ZIP64
      const loc = eocd - 20;
      if (loc < 0 || dv.getUint32(loc, true) !== 0x07064b50) throw new Error("Unsupported ZIP format.");
      const z = Number(dv.getBigUint64(loc + 8, true));
      count = Number(dv.getBigUint64(z + 32, true)); cdOff = Number(dv.getBigUint64(z + 48, true));
    }
    const utf8 = new TextDecoder("utf-8"), entries = [];
    let p = cdOff;
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("The ZIP's file list is damaged.");
      const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
      let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      let lho = dv.getUint32(p + 42, true);
      const name = utf8.decode(buf.subarray(p + 46, p + 46 + nl)).replace(/\\/g, "/");
      for (let e = p + 46 + nl, end = e + el; e + 4 <= end;) {                // ZIP64 sizes
        const id = dv.getUint16(e, true), sz = dv.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (lho === 0xffffffff) { lho = Number(dv.getBigUint64(q, true)); }
        }
        e += 4 + sz;
      }
      p += 46 + nl + el + cl;
      if (name.endsWith("/")) continue;
      entries.push({
        name, size: usize, encrypted: !!(flags & 1),
        async bytes() {
          if (this.encrypted) throw new Error(`"${name}" is password-protected.`);
          const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
          const data = buf.subarray(start, start + csize);
          if (method === 0) return data.slice();
          if (method === 8) return inflateRaw(data);
          throw new Error(`"${name}" uses a compression type this app can't read.`);
        },
      });
    }
    return entries;
  }

  /* ───────── git blob id (same as `git hash-object`) ───────── */
  async function gitBlobSha(bytes) {
    if (!(root.crypto && root.crypto.subtle)) return null;
    const head = new TextEncoder().encode("blob " + bytes.length + "\0");
    const all = new Uint8Array(head.length + bytes.length); all.set(head); all.set(bytes, head.length);
    const d = new Uint8Array(await root.crypto.subtle.digest("SHA-1", all));
    return Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  /* ───────── which ZIP entries to ignore ───────── */
  const JUNK = /(^|\/)(__MACOSX|\.git|\.DS_Store|Thumbs\.db|desktop\.ini|_site|node_modules|__pycache__)(\/|$)/i;
  const cleanName = (n) => n.replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "");
  const unsafe = (p) => !p || p.split("/").some((s) => s === "" || s === "." || s === "..");

  function dirsOf(files) {
    const dirs = new Set([""]);
    for (const f of files) {
      let i = f.lastIndexOf("/");
      while (i > 0) { const d = f.slice(0, i); if (dirs.has(d)) break; dirs.add(d); i = d.lastIndexOf("/"); }
    }
    return dirs;
  }
  const join = (a, b) => (a ? a + "/" + b : b);
  const parent = (p) => { const i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); };

  /* Decide where every file goes.
     names: paths inside the ZIP. files: Set of paths already in the repo.
     opts: { repoName, mode: "smart" | "folder", folder, strip: true|false|undefined } */
  function placeFiles(names, files, opts = {}) {
    const dirs = dirsOf(files);
    const segs = names.map((n) => n.split("/"));
    // Folders that every file sits inside (e.g. "mehedieh.github.io-master/").
    let common = 0;
    outer: for (; common < segs[0].length - 1; common++) {
      for (const s of segs) if (s.length - 1 <= common || s[common] !== segs[0][common]) break outer;
    }
    const top = common ? segs[0][0] : "";
    const dirNames = new Set([...dirs].map((d) => d.split("/").pop()));

    // 1) Is the top folder just a wrapper (to drop) or a real folder (to keep)?
    let strip = 0, why = "";
    if (common && opts.strip === true) { strip = 1; why = "you chose to drop it"; }
    else if (common && opts.strip === undefined) {
      const repo = (opts.repoName || "").toLowerCase(), t = top.toLowerCase();
      if (repo && (t === repo || t.startsWith(repo + "-") || t.startsWith(repo.split(".")[0] + "-"))) { strip = 1; why = "it is the repository's own name"; }
      else if (!files.size) { strip = 1; why = "it wraps everything"; }
      else if (!dirNames.has(top)) {
        // Drop it only if, without it, nested paths line up with the repo.
        const deep = segs.filter((s) => s.length > 2 && files.has(s.slice(1).join("/"))).length;
        if (deep) { strip = 1; why = "the paths inside it match the repository"; }
      }
    }
    const rels = segs.map((s) => s.slice(strip).join("/"));

    if (opts.mode === "folder") {
      const folder = (opts.folder || "").replace(/^\/+|\/+$/g, "");
      return { strip, top, why, base: folder,
        items: rels.map((r, i) => ({ name: names[i], path: join(folder, r), how: files.has(join(folder, r)) ? "exact" : "new" })) };
    }

    // 2) Smart: each top-level folder of the upload (and the loose files together)
    //    finds the folder in the repo where its paths fit best — so a ZIP with
    //    posts/ and img/ can send them to content/posts/ and static/img/.
    const bestBase = (list) => {
      let best = "", bestScore = 0;
      if (!files.size) return "";
      for (const P of dirs) {
        let score = 0;
        for (const r of list) {
          const t = join(P, r);
          if (files.has(t)) score += 2 + r.split("/").length;
          else if (r.includes("/") && dirs.has(parent(t))) score += 1;
        }
        if (score > bestScore || (score === bestScore && score > 0 && P.length < best.length)) { best = P; bestScore = score; }
      }
      return best;
    };
    const groupOf = (r) => (r.includes("/") ? r.split("/")[0] : "");
    const groups = new Map();
    rels.forEach((r) => { const g = groupOf(r); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); });
    const baseOf = new Map([...groups].map(([g, list]) => [g, bestBase(list)]));
    // 3) A file that doesn't fit there but whose name (or name + folders) exists in exactly one place goes to that place.
    const byTail = new Map();
    for (const f of files) {
      const parts = f.split("/");
      for (let i = 0; i < parts.length; i++) {
        const tail = parts.slice(i).join("/");
        byTail.set(tail, byTail.has(tail) && byTail.get(tail) !== f ? null : f);
      }
    }
    const items = rels.map((r, i) => {
      const t = join(baseOf.get(groupOf(r)), r);
      if (files.has(t)) return { name: names[i], path: t, how: "exact" };
      const m = byTail.get(r);
      if (m) return { name: names[i], path: m, how: "matched" };
      return { name: names[i], path: t, how: "new" };
    });
    const moved = [...baseOf].filter(([, b]) => b).map(([g, b]) => ({ from: g, to: join(b, g) }));
    return { strip, top, why, moved, items };
  }

  root.GP = { readZip, gitBlobSha, placeFiles, JUNK, cleanName, unsafe };
})(typeof window !== "undefined" ? window : globalThis);
