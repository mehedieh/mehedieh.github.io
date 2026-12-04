/* GitPocket — push files and ZIPs to GitHub from a phone.
   Talks only to api.github.com. The token lives in Writer's encrypted vault
   ("writer:vault" in localStorage) and is decrypted into memory on unlock. */
(() => {
  "use strict";
  const API = "https://api.github.com";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");
  const fmtSize = (b) => (b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(1) + " MB");
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso)) / 1000;
    return s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : s < 86400 ? Math.floor(s / 3600) + " h ago"
      : s < 2592000 ? Math.floor(s / 86400) + " d ago" : new Date(iso).toLocaleDateString();
  };
  const splitPath = (p) => { const i = p.lastIndexOf("/"); return i < 0 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)]; };
  const b64FromBytes = (u) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const bytesFromB64 = (b) => Uint8Array.from(atob(b.replace(/\s/g, "")), (c) => c.charCodeAt(0));
  const isBinary = (u) => { for (let i = 0, n = Math.min(u.length, 8000); i < n; i++) if (u[i] === 0) return true; return false; };

  const S = {
    session: null, user: null, repo: null, branch: "", tab: "upload",
    dir: "", listing: [], emptyRepo: false, file: null,
    commits: [], page: 1, more: false, repos: null,
    sources: [], entries: null, plan: null, showSame: false,
    opts: Object.assign({ mode: "smart", folder: "", strip: "auto", mirror: false }, store.get("push:opts") || {}),
    tree: null, deploy: null, busy: 0,
  };
  const R = () => S.repo.full_name;

  /* ───────── GitHub API ───────── */
  async function gh(path, opt = {}) {
    if (!S.session) throw Object.assign(new Error("Locked."), { status: 0 });
    const headers = { Authorization: "Bearer " + S.session.data.token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    let body = opt.body;
    if (body && typeof body !== "string") { body = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
    let r;
    try { r = await fetch(path.startsWith("http") ? path : API + path, { method: opt.method || "GET", headers, body, cache: "no-store" }); }
    catch { throw new Error("No connection to GitHub. Check your internet and try again."); }
    if (r.status === 204) return null;
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      let m = (j && j.message) || "HTTP " + r.status;
      if (j && j.errors && j.errors.length) m += ": " + j.errors.map((e) => e.message || e.code).join(", ");
      if (r.status === 401) m = "GitHub rejected the token (expired or revoked). Lock, then forget the token and add a new one.";
      else if (r.status === 403 && /rate limit/i.test(m)) m = "GitHub's rate limit was reached. Wait a few minutes and try again.";
      else if (r.status === 404 && /\/(contents|git)\//.test(path) && opt.method && opt.method !== "GET") m = "GitHub refused the write. Does the token have Contents: Read and write for this repository?";
      else if (/workflow/i.test(m)) m += " — your token needs the “workflow” scope to change files in .github/workflows.";
      throw Object.assign(new Error(m), { status: r.status });
    }
    return j;
  }

  /* ───────── UI helpers ───────── */
  function toast(msg, kind = "", ms) {
    const d = document.createElement("div"); d.className = "toast " + kind; d.textContent = msg;
    d.onclick = () => d.remove(); $("#toasts").append(d);
    setTimeout(() => d.remove(), ms || (kind === "err" ? 9000 : 3500));
  }
  async function busy(msg, fn) {
    S.busy++; $("#busyMsg").textContent = msg; $("#busy").hidden = false;
    try { return await fn(); }
    catch (e) { toast(e.message, "err"); if (e.status === 401) lockNow("The token was rejected. Unlock again, or forget it and add a new one."); }
    finally { if (--S.busy <= 0) { S.busy = 0; $("#busy").hidden = true; } poke(); }
  }
  const busyMsg = (m) => ($("#busyMsg").textContent = m);

  function sheet(html, ready, onClose) {
    const el = $("#sheet"); el.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`; el.hidden = false;
    el.onclick = (e) => { if (e.target === el) { closeSheet(); onClose && onClose(); } };
    ready && ready(el.firstElementChild);
  }
  function closeSheet() { const el = $("#sheet"); el.hidden = true; el.innerHTML = ""; }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#sheet").hidden) $("#sheet").click(); });

  function ask(title, fields, ok = "OK", note = "") {
    return new Promise((res) => {
      const done = (v) => { closeSheet(); res(v); };
      sheet(`<h3>${esc(title)}</h3><form class="body" autocomplete="off">${note ? `<p>${note}</p>` : ""}
        ${fields.map((f) => f.type === "check"
          ? `<label class="check"><input type="checkbox" name="${f.id}" ${f.value ? "checked" : ""}><span>${esc(f.label)}</span></label>`
          : `<label class="fld"><span>${esc(f.label)}</span>${f.type === "area"
            ? `<textarea name="${f.id}" rows="3" placeholder="${esc(f.ph || "")}">${esc(f.value || "")}</textarea>`
            : `<input name="${f.id}" value="${esc(f.value || "")}" placeholder="${esc(f.ph || "")}" autocapitalize="off" autocorrect="off" spellcheck="false">`}</label>`).join("")}
        <div class="foot" style="padding:8px 0 0;border:0"><button type="button" class="btn" data-x>Cancel</button><button class="btn btn--primary">${esc(ok)}</button></div></form>`,
      (sh) => {
        const f = $("form", sh), first = $("input:not([type=checkbox]),textarea", f);
        if (first) setTimeout(() => { first.focus(); if (first.select && fields[0].select) first.select(); }, 60);
        $("[data-x]", f).onclick = () => done(null);
        f.onsubmit = (e) => { e.preventDefault(); const v = {}; fields.forEach((x) => (v[x.id] = x.type === "check" ? f.elements[x.id].checked : f.elements[x.id].value)); done(v); };
      }, () => res(null));
    });
  }
  function confirmSheet(title, msg, ok = "Continue", danger = false) {
    return new Promise((res) => {
      sheet(`<h3>${esc(title)}</h3><div class="body"><p>${msg}</p></div>
        <div class="foot"><button class="btn" data-x>Cancel</button><button class="btn ${danger ? "btn--danger" : "btn--primary"}" data-ok>${esc(ok)}</button></div>`,
      (sh) => { $("[data-x]", sh).onclick = () => { closeSheet(); res(false); }; $("[data-ok]", sh).onclick = () => { closeSheet(); res(true); }; }, () => res(false));
    });
  }

  /* ───────── vault (same format as Writer, /admin/app.js) ───────── */
  const VAULT_KEY = "writer:vault", GUARD_KEY = "writer:guard";
  const PBKDF2_ITER = 600000, AAD = new TextEncoder().encode("mehedieh-writer-vault-v1"), MAX_FAILS = 10;
  const IDLE_LOCK_MS = 15 * 60 * 1000, HIDDEN_LOCK_MS = 5 * 60 * 1000;
  const toB64 = (buf) => b64FromBytes(new Uint8Array(buf));
  const fromB64 = (s) => bytesFromB64(s);
  async function deriveKey(pw, salt, iterations) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function sealVault(key, iter, salt, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, new TextEncoder().encode(JSON.stringify(data)));
    store.set(VAULT_KEY, { v: 1, kdf: "PBKDF2-SHA256", iter, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) });
  }
  async function openVault(pw) {
    const v = store.get(VAULT_KEY), salt = fromB64(v.salt), key = await deriveKey(pw, salt, v.iter);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(v.iv), additionalData: AAD }, key, fromB64(v.ct));
    return { key, salt, iter: v.iter, data: JSON.parse(new TextDecoder().decode(pt)) };
  }
  const guard = () => store.get(GUARD_KEY) || { fails: 0, until: 0 };
  function registerFail() {
    const g = guard(); g.fails += 1;
    g.until = g.fails >= 3 ? Date.now() + Math.min(5000 * 2 ** (g.fails - 3), 15 * 60 * 1000) : 0;
    store.set(GUARD_KEY, g); return g;
  }
  function passwordProblem(pw, pw2, tok) {
    if (pw.length < 12) return "Use at least 12 characters for the password.";
    if (pw !== pw2) return "The two passwords don't match.";
    if (tok && pw === tok) return "The password must not be the token itself.";
    if (/^(.)\1+$/.test(pw) || /^(?:password|qwerty|123456|admin|writer)/i.test(pw)) return "That password is too easy to guess.";
    return "";
  }

  const lockSay = (m, k = "err") => { const el = $("#lockMsg"); el.textContent = m; el.className = "lock__msg " + (m ? k : ""); };
  function showLock(msg = "", kind = "err") {
    S.session = null; S.user = null; S.tree = null; closeSheet();
    document.body.classList.add("locked");
    const has = !!store.get(VAULT_KEY);
    $("#unlockForm").hidden = !has; $("#setupForm").hidden = has; $("#resetBtn").hidden = !has;
    $("#lockTitle").textContent = has ? "GitPocket is locked" : "Connect GitHub";
    $("#lockIntro").textContent = has ? "Enter your password (the same one you use for Writer)." : "Paste a GitHub token and choose a password to protect it on this device.";
    lockSay(msg, kind);
    if (!window.crypto || !crypto.subtle) lockSay("This page must be opened over https:// to work.");
    setTimeout(() => (has ? $("#uPw") : $("#nTok")).focus(), 60);
  }
  function lockNow(msg = "Locked.") { if (store.get(VAULT_KEY)) showLock(msg, "info"); }

  $("#unlockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const g = guard();
    if (g.until > Date.now()) return lockSay(`Too many attempts. Try again in ${Math.ceil((g.until - Date.now()) / 1000)} s.`);
    const btn = $("#uBtn"); btn.disabled = true; btn.textContent = "Unlocking…"; lockSay("");
    try {
      const s = await openVault($("#uPw").value);
      store.del(GUARD_KEY); $("#uPw").value = "";
      S.session = s; await start();
    } catch (err) {
      if (S.session) { lockSay(err.message); S.session = null; return; }
      const ng = registerFail();
      if (ng.fails >= MAX_FAILS) { store.del(VAULT_KEY); store.del(GUARD_KEY); showLock("Too many wrong passwords — the saved token was erased. Set it up again."); }
      else { lockSay(`Wrong password. ${MAX_FAILS - ng.fails} attempt${MAX_FAILS - ng.fails === 1 ? "" : "s"} left before the token is erased.`); $("#uPw").select(); }
    } finally { btn.disabled = false; btn.textContent = "Unlock"; }
  });
  $("#nPw").addEventListener("input", () => {
    const pw = $("#nPw").value, el = $("#pwStrength");
    const score = Math.min(pw.length, 24) / 6 + [/[a-z]/, /[A-Z]/, /\d/, /[^\w\s]/, /\s/].filter((r) => r.test(pw)).length;
    el.textContent = !pw ? "" : pw.length < 12 ? "Too short" : score >= 7 ? "Strong" : score >= 5 ? "Good" : "Weak";
  });
  $("#setupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tok = $("#nTok").value.trim(), pw = $("#nPw").value;
    const problem = !tok ? "Paste your GitHub token." : passwordProblem(pw, $("#nPw2").value, tok);
    if (problem) return lockSay(problem);
    const btn = $("#nBtn"); btn.disabled = true; btn.textContent = "Checking token…"; lockSay("");
    try {
      S.session = { data: { token: tok, owner: "mehedieh", repo: "mehedieh.github.io", branch: "master" } };
      const me = await gh("/user");
      S.session.data.owner = me.login === "mehedieh" ? "mehedieh" : me.login;
      if (me.login !== "mehedieh") S.session.data.repo = me.login + ".github.io";
      btn.textContent = "Encrypting…";
      const salt = crypto.getRandomValues(new Uint8Array(16)), key = await deriveKey(pw, salt, PBKDF2_ITER);
      await sealVault(key, PBKDF2_ITER, salt, S.session.data);
      S.session.key = key; S.session.salt = salt; S.session.iter = PBKDF2_ITER;
      store.del(GUARD_KEY); ["#nTok", "#nPw", "#nPw2"].forEach((s) => ($(s).value = ""));
      await start();
    } catch (err) { S.session = null; lockSay(err.message); }
    finally { btn.disabled = false; btn.textContent = "Secure & connect"; }
  });
  $("#resetBtn").onclick = async () => {
    if (!await confirmSheet("Forget the token?", "The encrypted token is erased from this device, for both GitPocket and Writer. Nothing on GitHub changes. You can paste a token again afterwards.", "Forget token", true)) return;
    store.del(VAULT_KEY); store.del(GUARD_KEY); showLock("Token forgotten.", "info");
  };

  /* auto-lock when idle or in the background (never mid-upload) */
  let idleT = 0, hiddenT = 0;
  function poke() { clearTimeout(idleT); if (S.session) idleT = setTimeout(() => (S.busy ? poke() : lockNow("Locked after 15 minutes of inactivity.")), IDLE_LOCK_MS); }
  ["pointerdown", "keydown", "scroll"].forEach((ev) => document.addEventListener(ev, poke, { passive: true, capture: true }));
  document.addEventListener("visibilitychange", () => {
    clearTimeout(hiddenT);
    if (document.hidden && S.session) hiddenT = setTimeout(() => { if (!S.busy) lockNow("Locked while in the background."); }, HIDDEN_LOCK_MS);
  });

  /* ───────── start ───────── */
  async function start() {
    S.user = await gh("/user");
    const last = store.get("push:repo");
    const full = last || `${S.session.data.owner}/${S.session.data.repo}`;
    let repo;
    try { repo = await gh(`/repos/${full}`); }
    catch { repo = null; }
    document.body.classList.remove("locked"); lockSay("");
    $("#meBtn").innerHTML = S.user.avatar_url ? `<img alt="" src="${esc(S.user.avatar_url)}&s=64">` : `<i>${esc(S.user.login[0])}</i>`;
    poke();
    if (repo) await selectRepo(repo, store.get("push:branch:" + repo.full_name));
    else { S.repo = null; renderTop(); render(); openRepoPicker(); }
  }

  /* ───────── repos & branches ───────── */
  async function selectRepo(repo, branch) {
    S.repo = repo; store.set("push:repo", repo.full_name);
    S.branch = branch || repo.default_branch || "master";
    if (branch && branch !== repo.default_branch) { try { await gh(`/repos/${R()}/branches/${encPath(branch)}`); } catch { S.branch = repo.default_branch; } }
    store.set("push:branch:" + R(), S.branch);
    resetRepoState(); renderTop(); await loadTab();
  }
  function resetRepoState() { S.dir = ""; S.file = null; S.commits = []; S.tree = null; S.plan = null; if (S.entries) S.entries.forEach((e) => delete e.cmp); }
  function renderTop() {
    $("#repoName").textContent = S.repo ? S.repo.name : "Choose…";
    $("#branchName").textContent = S.repo ? S.branch : "—";
  }
  async function openRepoPicker() {
    if (!S.repos) await busy("Loading repositories…", async () => {
      let all = [];
      for (let page = 1; page <= 5; page++) {
        const r = await gh(`/user/repos?per_page=100&sort=pushed&page=${page}`);
        all = all.concat(r); if (r.length < 100) break;
      }
      S.repos = all;
    });
    if (!S.repos) return;
    const draw = (q) => S.repos.filter((r) => r.full_name.toLowerCase().includes(q.toLowerCase())).slice(0, 150).map((r) =>
      `<li data-r="${esc(r.full_name)}" class="${S.repo && r.full_name === R() ? "cur" : ""}"><span><b>${esc(r.full_name)}</b><small>${r.private ? "Private" : "Public"} · pushed ${ago(r.pushed_at || r.updated_at)}</small></span></li>`).join("")
      || `<li class="muted">No matching repositories</li>`;
    sheet(`<h3>Repositories</h3><div class="body"><input id="rq" placeholder="Filter repositories" autocapitalize="off"><ul class="pick" id="rl">${draw("")}</ul></div>
      <div class="foot"><button class="btn" data-x>Close</button><button class="btn btn--primary" data-new>New repository</button></div>`, (sh) => {
      $("#rq", sh).oninput = (e) => ($("#rl", sh).innerHTML = draw(e.target.value));
      $("#rl", sh).onclick = (e) => {
        const li = e.target.closest("[data-r]"); if (!li) return; closeSheet();
        const r = S.repos.find((x) => x.full_name === li.dataset.r);
        busy("Opening " + r.name + "…", () => selectRepo(r, store.get("push:branch:" + r.full_name)));
      };
      $("[data-x]", sh).onclick = closeSheet;
      $("[data-new]", sh).onclick = newRepo;
    });
  }
  async function newRepo() {
    closeSheet();
    const v = await ask("New repository", [
      { id: "name", label: "Name", ph: "my-project" }, { id: "desc", label: "Description (optional)" },
      { id: "priv", label: "Private", type: "check", value: true }, { id: "readme", label: "Start with a README", type: "check", value: false }], "Create");
    if (!v || !v.name.trim()) return;
    await busy("Creating repository…", async () => {
      const r = await gh("/user/repos", { method: "POST", body: { name: v.name.trim(), description: v.desc, private: v.priv, auto_init: v.readme } });
      (S.repos = S.repos || []).unshift(r); await selectRepo(r); toast("Created " + r.full_name, "ok");
    });
  }
  async function openBranchPicker() {
    if (!S.repo) return openRepoPicker();
    let br = null;
    await busy("Loading branches…", async () => { br = await gh(`/repos/${R()}/branches?per_page=100`); });
    if (!br) return;
    const draw = (q) => br.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())).map((b) =>
      `<li data-b="${esc(b.name)}" class="${b.name === S.branch ? "cur" : ""}"><span><b>${esc(b.name)}</b>${b.name === S.repo.default_branch ? "<small>default branch</small>" : ""}</span></li>`).join("")
      || `<li class="muted">No branches yet — push something first.</li>`;
    sheet(`<h3>Branches</h3><div class="body"><input id="bq" placeholder="Filter branches" autocapitalize="off"><ul class="pick" id="bl">${draw("")}</ul></div>
      <div class="foot"><button class="btn" data-x>Close</button><button class="btn btn--primary" data-new>New branch</button></div>`, (sh) => {
      $("#bq", sh).oninput = (e) => ($("#bl", sh).innerHTML = draw(e.target.value));
      $("#bl", sh).onclick = (e) => {
        const li = e.target.closest("[data-b]"); if (!li) return; closeSheet();
        S.branch = li.dataset.b; store.set("push:branch:" + R(), S.branch); resetRepoState(); renderTop(); busy("Switching…", loadTab);
      };
      $("[data-x]", sh).onclick = closeSheet;
      $("[data-new]", sh).onclick = async () => {
        closeSheet();
        const v = await ask("New branch", [{ id: "name", label: "Branch name", ph: "draft/new-post" }], "Create branch", `It starts from <b>${esc(S.branch)}</b>.`);
        if (!v || !v.name.trim()) return;
        await busy("Creating branch…", async () => {
          const head = await getHead(); if (!head) throw new Error("This repository is empty. Push something first.");
          await gh(`/repos/${R()}/git/refs`, { method: "POST", body: { ref: "refs/heads/" + v.name.trim(), sha: head } });
          S.branch = v.name.trim(); store.set("push:branch:" + R(), S.branch); resetRepoState(); renderTop();
          toast("Now on " + S.branch, "ok"); await loadTab();
        });
      };
    });
  }
  $("#repoBtn").onclick = openRepoPicker;
  $("#branchBtn").onclick = openBranchPicker;
  $("#meBtn").onclick = () => {
    const theme = document.documentElement.getAttribute("data-theme");
    sheet(`<h3>${esc(S.user.login)}</h3><div class="body"><p>Unlocked. GitPocket locks itself after 15 minutes idle or 5 minutes in the background.</p>
      ${S.repo ? `<p><a href="${esc(S.repo.html_url)}/tree/${encPath(S.branch)}" target="_blank" rel="noopener">Open ${esc(R())} on GitHub ↗</a></p>` : ""}</div>
      <div class="foot"><button class="btn" data-theme>${theme === "dark" ? "Light" : "Dark"} theme</button><button class="btn btn--primary" data-lock>Lock now</button></div>`, (sh) => {
      $("[data-lock]", sh).onclick = () => { closeSheet(); lockNow("Locked."); };
      $("[data-theme]", sh).onclick = () => {
        const next = theme === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", next); try { localStorage.setItem("theme", next); } catch {}
        closeSheet();
      };
    });
  };

  /* ───────── git data: many files → one commit ───────── */
  async function getHead() {
    try { return (await gh(`/repos/${R()}/git/ref/heads/${encPath(S.branch)}`)).object.sha; }
    catch (e) {
      if (e.status === 409) return null;
      if (e.status === 404) {
        const any = await gh(`/repos/${R()}/branches?per_page=1`).catch(() => []);
        if (!any.length) return null;
        throw new Error(`Branch “${S.branch}” doesn't exist any more. Pick another branch.`);
      }
      throw e;
    }
  }
  async function loadTree() {
    const head = await getHead();
    if (S.tree && S.tree.head === head) return S.tree;
    const map = new Map(); let truncated = false;
    if (head) {
      const c = await gh(`/repos/${R()}/git/commits/${head}`);
      const t = await gh(`/repos/${R()}/git/trees/${c.tree.sha}?recursive=1`);
      truncated = !!t.truncated;
      for (const x of t.tree) if (x.type === "blob") map.set(x.path, { sha: x.sha, mode: x.mode });
    }
    S.tree = { head, map, truncated };
    return S.tree;
  }
  /* files: [{path, bytes, mode?}], deletes: [path] */
  async function commitFiles(files, deletes, message, prog = () => {}) {
    files = files.slice();
    let head = await getHead();
    if (!head) {
      const f = files.shift(); if (!f) throw new Error("Nothing to commit.");
      prog(0, 1, "Creating the first commit…");
      const r = await gh(`/repos/${R()}/contents/${encPath(f.path)}`, { method: "PUT", body: { message, content: b64FromBytes(f.bytes) } });
      S.repo = await gh(`/repos/${R()}`); S.branch = S.repo.default_branch; store.set("push:branch:" + R(), S.branch); renderTop();
      if (!files.length && !deletes.length) { S.tree = null; return r.commit.sha; }
      head = await getHead();
    }
    const base = await gh(`/repos/${R()}/git/commits/${head}`);
    const entries = []; let done = 0;
    const queue = files.slice(), total = files.length;
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const f = queue.shift();
        const b = await gh(`/repos/${R()}/git/blobs`, { method: "POST", body: { content: b64FromBytes(f.bytes), encoding: "base64" } });
        entries.push({ path: f.path, mode: f.mode || "100644", type: "blob", sha: b.sha });
        done++; prog(done, total, `Uploading ${done} of ${total}…`);
      }
    }));
    for (const p of deletes) entries.push({ path: p, mode: "100644", type: "blob", sha: null });
    prog(total, total, "Creating commit…");
    const tree = await gh(`/repos/${R()}/git/trees`, { method: "POST", body: { base_tree: base.tree.sha, tree: entries } });
    if (tree.sha === base.tree.sha) throw new Error("No changes — everything already matches the branch.");
    const c = await gh(`/repos/${R()}/git/commits`, { method: "POST", body: { message, tree: tree.sha, parents: [head] } });
    prog(total, total, `Pushing to ${S.branch}…`);
    try { await gh(`/repos/${R()}/git/refs/heads/${encPath(S.branch)}`, { method: "PATCH", body: { sha: c.sha } }); }
    catch (e) { if (e.status === 422) throw new Error(`${S.branch} changed on GitHub while you were working. Nothing was lost — tap the button again to retry.`); throw e; }
    S.tree = null; S.commits = [];
    watchDeploy(c.sha);
    return c.sha;
  }

  /* ───────── deploy watcher (GitHub Actions) ───────── */
  function drawDeploy() {
    const el = $("#deploy"), d = S.deploy;
    if (!d) { el.hidden = true; return; }
    el.hidden = false; el.className = "deploy " + (d.state === "ok" ? "ok" : d.state === "fail" ? "fail" : "");
    const site = /\.github\.io$/i.test(S.repo ? S.repo.name : "") ? "https://" + S.repo.name.toLowerCase() + "/" : "";
    const txt = d.state === "ok" ? "Live — the site is updated" : d.state === "fail" ? "Build failed" : d.state === "wait" ? "Waiting for the build to start…" : `Building ${d.name ? "(" + esc(d.name) + ")" : ""}…`;
    el.innerHTML = `<i class="dot"></i><span>${txt}</span>
      ${d.state === "ok" && site ? `<a href="${site}" target="_blank" rel="noopener">Open site</a>` : d.url ? `<a href="${esc(d.url)}" target="_blank" rel="noopener">Details</a>` : ""}
      <button class="x" aria-label="Dismiss">×</button>`;
    $(".x", el).onclick = () => { S.deploy = null; drawDeploy(); };
  }
  async function watchDeploy(sha) {
    const repo = R();
    S.deploy = { sha, state: "wait", t0: Date.now() }; drawDeploy();
    for (let i = 0; i < 80; i++) {
      await sleep(i < 4 ? 4000 : 6000);
      if (!S.deploy || S.deploy.sha !== sha || !S.repo || R() !== repo || !S.session) return;
      let runs;
      try { runs = (await gh(`/repos/${repo}/actions/runs?head_sha=${sha}&per_page=10`)).workflow_runs || []; }
      catch (e) { if (e.status === 403 || e.status === 404) { S.deploy = null; drawDeploy(); return; } continue; }
      if (!runs.length) { if (Date.now() - S.deploy.t0 > 50000) { S.deploy = null; drawDeploy(); } continue; }
      const run = runs.find((r) => /pages|deploy|build/i.test(r.name)) || runs[0];
      Object.assign(S.deploy, { url: run.html_url, name: run.name });
      if (run.status === "completed") {
        S.deploy.state = run.conclusion === "success" ? "ok" : "fail"; drawDeploy();
        toast(run.conclusion === "success" ? "Deployed ✓" : `“${run.name}” ${run.conclusion}. Tap Details.`, run.conclusion === "success" ? "ok" : "err");
        return;
      }
      S.deploy.state = "run"; drawDeploy();
    }
  }

  /* ───────── tabs ───────── */
  $$("#tabs button").forEach((b) => (b.onclick = async () => {
    if (S.file && S.file.dirty && !await confirmSheet("Discard your edits?", "The file has changes you haven't committed.", "Discard", true)) return;
    S.tab = b.dataset.tab; S.file = null;
    $$("#tabs button").forEach((x) => (x === b ? x.setAttribute("aria-current", "page") : x.removeAttribute("aria-current")));
    busy("Loading…", loadTab);
  }));
  async function loadTab() {
    if (!S.repo) return render();
    if (S.tab === "files") await loadDir(S.dir);
    else if (S.tab === "history") await loadHistory(false);
    else { render(); if (S.entries && !S.plan) await analyze(); }
  }
  function render() {
    const m = $("#main");
    if (!S.repo) {
      m.innerHTML = `<div class="empty"><h3>No repository selected</h3><p>Choose one of your GitHub repositories.</p><button class="btn btn--primary" id="pickR">Choose repository</button></div>`;
      $("#pickR").onclick = openRepoPicker; return;
    }
    if (S.tab === "upload") renderUpload();
    else if (S.tab === "files") S.file ? renderEditor() : renderDir();
    else renderHistory();
  }

  /* ═════════ PUSH TAB: ZIPs + files, placed automatically ═════════ */
  function saveOpts() { store.set("push:opts", S.opts); }
  function renderUpload() {
    const m = $("#main"), n = S.entries ? S.entries.length : 0, o = S.opts;
    m.innerHTML = `<div class="wrap">
      <h2 class="title">Push files</h2>
      <p class="sub">To <b>${esc(R())}</b> on <b>${esc(S.branch)}</b>. ZIPs are unpacked automatically and each file goes to its place.</p>
      <label class="drop ${n ? "drop--compact" : ""}" id="drop">
        <input type="file" id="pick" multiple aria-label="Choose a ZIP or files">
        <span class="drop__icon"><svg viewBox="0 0 24 24"><path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg></span>
        <span class="drop__txt"><b>${n ? "Add more files" : "Choose a ZIP or files"}</b>
        <small>${n ? "ZIPs and single files can be mixed" : "Pick a ZIP of your changes (or the whole project), or any files. Nothing is pushed until you review it."}</small></span>
      </label>
      ${S.sources.length ? `<div class="chips">${S.sources.map((s, i) => `<span class="chip">${esc(s.name)} · ${s.count} file${s.count === 1 ? "" : "s"}<button data-rm="${i}" aria-label="Remove">×</button></span>`).join("")}</div>` : ""}
      ${n ? `<p class="where" id="where"></p><div id="plan"></div>
        <details class="panel" id="placeBox" ${S.placeOpen ? "open" : ""}><summary>Change where files go <span class="muted">· ${o.mode === "smart" ? "Automatic" : "Into " + esc(o.folder || "/")}</span></summary>
        <div class="seg" role="group"><button type="button" data-mode="smart" aria-pressed="${o.mode === "smart"}">Automatic</button><button type="button" data-mode="folder" aria-pressed="${o.mode === "folder"}">Into a folder</button></div>
        ${o.mode === "folder" ? `<label class="fld"><span>Folder in the repository (empty = top level)</span><input id="oFolder" value="${esc(o.folder)}" placeholder="e.g. static/img/posts" autocapitalize="off" spellcheck="false"></label>
          <label class="check"><input type="checkbox" id="oMirror" ${o.mirror ? "checked" : ""}><span><b>Mirror</b> — also delete files in that folder that aren't in the upload</span></label>` : ""}
        <label class="fld"><span>Top folder inside the ZIP</span><select id="oStrip">
          <option value="auto" ${o.strip === "auto" ? "selected" : ""}>Decide automatically</option>
          <option value="yes" ${o.strip === "yes" ? "selected" : ""}>Drop it (it's just a wrapper)</option>
          <option value="no" ${o.strip === "no" ? "selected" : ""}>Keep it as a folder</option></select></label>
        <p class="muted" style="font-size:13px;margin:0">Tip: tap any file in the list to send it somewhere else or skip it.</p>
      </details>` : ""}
    </div>`;
    const drop = $("#drop"), pick = $("#pick");
    pick.onchange = () => { addSources([...pick.files]); pick.value = ""; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); addSources([...e.dataTransfer.files]); };
    $$("[data-rm]", m).forEach((b) => (b.onclick = (e) => { e.preventDefault(); removeSource(+b.dataset.rm); }));
    if ($("#placeBox")) $("#placeBox").ontoggle = (e) => (S.placeOpen = e.target.open);
    $$("[data-mode]", m).forEach((b) => (b.onclick = () => { o.mode = b.dataset.mode; S.placeOpen = true; saveOpts(); renderUpload(); busy("Placing files…", analyze); }));
    const re = () => { saveOpts(); busy("Placing files…", analyze); };
    if ($("#oFolder")) $("#oFolder").onchange = (e) => { o.folder = e.target.value.trim().replace(/^\/+|\/+$/g, ""); re(); };
    if ($("#oMirror")) $("#oMirror").onchange = (e) => { o.mirror = e.target.checked; re(); };
    if ($("#oStrip")) $("#oStrip").onchange = (e) => { o.strip = e.target.value; re(); };
    if (S.plan) drawPlan();
  }
  async function addSources(list) {
    if (!list.length) return;
    await busy("Reading…", async () => {
      S.entries = S.entries || [];
      for (const f of list) {
        const isZip = /\.zip$/i.test(f.name) || /zip/.test(f.type);
        if (isZip) {
          busyMsg("Unpacking " + f.name + "…");
          const ents = await GP.readZip(f); let count = 0;
          for (const e of ents) {
            const name = GP.cleanName(e.name);
            if (GP.JUNK.test(name) || GP.unsafe(name)) continue;
            if (e.size > 95 * 1048576) { toast(`Skipped ${name}: over GitHub's 100 MB limit.`, "err"); continue; }
            S.entries.push({ name, src: f.name, bytes: await e.bytes() }); count++;
          }
          S.sources.push({ name: f.name, count, zip: true });
          if (!count) toast(f.name + " has no files to push.", "err");
        } else {
          if (f.size > 95 * 1048576) { toast(`Skipped ${f.name}: over GitHub's 100 MB limit.`, "err"); continue; }
          S.entries.push({ name: f.name, src: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
          S.sources.push({ name: f.name, count: 1 });
        }
      }
      if (!S.entries.length) S.entries = null;
      S.edits = {};
      renderUpload();
      if (S.entries) await analyze();
    });
  }
  function removeSource(i) {
    const s = S.sources.splice(i, 1)[0];
    S.entries = (S.entries || []).filter((e) => e.src !== s.name);
    if (!S.entries.length) { S.entries = null; S.plan = null; S.sources = []; }
    renderUpload(); if (S.entries) busy("Placing files…", analyze);
  }
  async function analyze() {
    if (!S.entries || !S.entries.length) return;
    const tree = await loadTree();
    const files = new Set(tree.map.keys()), o = S.opts;
    // A ZIP's wrapper folder only matters for ZIP entries; loose files have no folder.
    const names = S.entries.map((e) => e.name);
    const placed = GP.placeFiles(names, files, {
      repoName: S.repo.name, mode: o.mode, folder: o.folder,
      strip: o.strip === "yes" ? true : o.strip === "no" ? false : undefined,
    });
    S.edits = S.edits || {};
    const items = [], byPath = new Map();
    for (let i = 0; i < S.entries.length; i++) {
      const e = S.entries[i], pl = placed.items[i];
      const ed = S.edits[e.src + "\n" + e.name] || {};
      const path = ed.path || pl.path;
      const ex = tree.map.get(path);
      if (!e.sha) e.sha = await GP.gitBlobSha(e.bytes);
      const st = !ex ? "a" : e.sha && e.sha === ex.sha ? "s" : "m";
      const it = { e, path, how: ed.path ? "you" : pl.how, st, skip: !!ed.skip, mode: ex ? ex.mode : "100644", dup: false };
      if (byPath.has(path)) byPath.get(path).dup = true;   // last one wins
      byPath.set(path, it); items.push(it);
    }
    let dels = [];
    if (o.mode === "folder" && o.mirror) {
      if (tree.truncated) toast("This repository is too big to compare fully, so Mirror is off for this push.", "err");
      else {
        const pre = o.folder ? o.folder + "/" : "";
        dels = [...tree.map.keys()].filter((p) => p.startsWith(pre) && !byPath.has(p)).sort();
      }
    }
    S.plan = { items, dels, placed, empty: !tree.head };
    if (S.tab === "upload") drawPlan();
  }
  function drawPlan() {
    const p = S.plan, el = $("#plan"); if (!el || !p) return;
    const w = $("#where"), pl = p.placed;
    if (w) w.innerHTML = (pl.strip ? `Dropped the ZIP's top folder <b>${esc(pl.top)}/</b>${pl.why ? " — " + esc(pl.why) : ""}. ` : pl.top ? `Kept the top folder <b>${esc(pl.top)}/</b>. ` : "")
      + (S.opts.mode === "folder" ? `Everything goes into <b>${esc(S.opts.folder || "/")}</b>.`
        : p.empty ? "The repository is empty, so files go to the top level."
        : (pl.moved.length ? pl.moved.map((x) => x.from ? `<b>${esc(x.from)}/</b> → <b>${esc(x.to)}/</b>` : `loose files → <b>${esc(x.to)}/</b>`).join(", ") + ". " : "")
          + "Files that already exist in the repo are updated in place. Tap any file to change where it goes.");
    const live = p.items.filter((i) => !i.dup);
    const add = live.filter((i) => i.st === "a" && !i.skip), mod = live.filter((i) => i.st === "m" && !i.skip), same = live.filter((i) => i.st === "s");
    const n = add.length + mod.length + p.dels.length;
    const note = (i) => i.how === "matched" ? "matched by name" : i.how === "you" ? "edited" : "";
    const row = (i, k) => { const [d, f] = splitPath(i.path); return `<li class="tap ${i.skip ? "skip" : ""}" data-k="${k}"><span class="st ${i.skip ? "s" : i.st}">${{ a: "+", m: "•", s: "=" }[i.st]}</span>
      <span class="p"><b>${esc(f)}</b><small>${esc(d || "/")}</small></span>${note(i) ? `<span class="note">${note(i)}</span>` : ""}</li>`; };
    const idx = (i) => p.items.indexOf(i);
    const changed = [...add, ...mod, ...live.filter((i) => i.skip && i.st !== "s")].sort((a, b) => a.path.localeCompare(b.path));
    el.innerHTML = `
      <div class="stats"><span class="pill a">+${add.length} new</span><span class="pill m">${mod.length} changed</span>${p.dels.length ? `<span class="pill d">−${p.dels.length} deleted</span>` : ""}${same.length ? `<span class="pill">${same.length} unchanged</span>` : ""}</div>
      ${p.items.some((i) => i.dup) ? `<p class="warn">Some files landed on the same path; only the last one is used.</p>` : ""}
      ${changed.length || p.dels.length ? `<ul class="rows">${changed.slice(0, 400).map((i) => row(i, idx(i))).join("")}
        ${p.dels.slice(0, 200).map((d) => { const [a, b] = splitPath(d); return `<li><span class="st d">−</span><span class="p"><b>${esc(b)}</b><small>${esc(a || "/")}</small></span></li>`; }).join("")}
</ul>` : ""}
      ${same.length ? (S.showSame ? `<ul class="rows" style="margin-top:10px">${same.slice(0, 400).map((i) => row(i, idx(i))).join("")}</ul>` : `<button class="more" id="showSame">Show ${same.length} unchanged file${same.length === 1 ? "" : "s"}</button>`) : ""}
      ${n ? `<div class="commit">
        <div class="progress" id="prog" hidden><i></i></div>
        <input id="cMsg" value="${esc(defaultMessage(add, mod, p.dels))}" aria-label="Commit summary" placeholder="Summary (required)">
        <textarea id="cDesc" rows="1" placeholder="Description (optional)"></textarea>
        <button class="btn btn--go btn--wide" id="pushBtn">Commit ${n} change${n === 1 ? "" : "s"} &amp; push to ${esc(S.branch)}</button>
      </div>` : `<div class="empty"><h3>Already up to date</h3><p>Every file is identical to what's on ${esc(S.branch)}.</p></div>`}`;
    $$("[data-k]", el).forEach((li) => (li.onclick = () => editItem(p.items[+li.dataset.k])));
    const ss = $("#showSame"); if (ss) ss.onclick = () => { S.showSame = true; drawPlan(); };
    const pb = $("#pushBtn"); if (pb) pb.onclick = pushPlan;
  }
  function defaultMessage(add, mod, dels) {
    const all = [...add, ...mod];
    if (all.length === 1 && !dels.length) return (add.length ? "Add " : "Update ") + all[0].path.split("/").pop();
    if (!all.length && dels.length) return `Delete ${dels.length} file${dels.length === 1 ? "" : "s"}`;
    const zip = S.sources.find((s) => s.zip);
    return zip ? "Update from " + zip.name : `Update ${all.length} files`;
  }
  async function editItem(it) {
    const key = it.e.src + "\n" + it.e.name;
    const v = await ask("Where should this file go?", [
      { id: "path", label: "Path in the repository", value: it.path },
      { id: "skip", label: "Don't push this file", type: "check", value: it.skip }], "Save",
      `From <code>${esc(it.e.src === it.e.name ? it.e.name : it.e.src + " › " + it.e.name)}</code> · ${fmtSize(it.e.bytes.length)}`);
    if (!v) return;
    const path = v.path.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (GP.unsafe(path)) return toast("That path isn't valid.", "err");
    S.edits[key] = { path: path !== it.path || S.edits[key]?.path ? path : undefined, skip: v.skip };
    await busy("Updating…", analyze);
  }
  async function pushPlan() {
    const p = S.plan, msg = $("#cMsg").value.trim(), desc = $("#cDesc").value.trim();
    if (!msg) { $("#cMsg").focus(); return toast("Write a short summary first.", "err"); }
    const live = p.items.filter((i) => !i.dup && !i.skip && i.st !== "s");
    if (p.dels.length && !await confirmSheet(`Delete ${p.dels.length} file${p.dels.length === 1 ? "" : "s"}?`,
      `Mirror mode removes ${p.dels.length} file(s) from <b>${esc(S.opts.folder || "the repository")}</b> on <b>${esc(S.branch)}</b> because they aren't in your upload.`, "Delete and push", true)) return;
    const prog = $("#prog"); prog.hidden = false;
    await busy("Uploading…", async () => {
      const sha = await commitFiles(live.map((i) => ({ path: i.path, bytes: i.e.bytes, mode: i.mode })), p.dels,
        msg + (desc ? "\n\n" + desc : ""), (a, b, t) => { busyMsg(t); prog.firstElementChild.style.width = (b ? Math.round((a / b) * 100) : 100) + "%"; });
      toast(`Pushed ${live.length + p.dels.length} change${live.length + p.dels.length === 1 ? "" : "s"} to ${S.branch} · ${sha.slice(0, 7)}`, "ok", 5000);
      S.entries = null; S.sources = []; S.plan = null; S.edits = {}; S.showSame = false;
      renderUpload();
    });
  }

  /* ═════════ FILES TAB ═════════ */
  const ICO_DIR = `<svg class="ico" viewBox="0 0 16 16"><path d="M1.75 1A1.75 1.75 0 0 0 0 2.75v10.5C0 14.22.78 15 1.75 15h12.5A1.75 1.75 0 0 0 16 13.25v-8.5A1.75 1.75 0 0 0 14.25 3H7.5a.25.25 0 0 1-.2-.1l-.9-1.2C6.07 1.26 5.55 1 5 1H1.75Z"/></svg>`;
  const ICO_FILE = `<svg class="ico" viewBox="0 0 16 16"><path d="M2 1.75C2 .78 2.78 0 3.75 0h6.59c.47 0 .91.18 1.24.51l2.91 2.91c.33.33.51.77.51 1.24v9.59A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .14.11.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.06V4.25c0 .14.11.25.25.25h2.69Z"/></svg>`;
  async function loadDir(dir) {
    S.dir = dir; S.file = null;
    try {
      const r = await gh(`/repos/${R()}/contents${dir ? "/" + encPath(dir) : ""}?ref=${encodeURIComponent(S.branch)}`);
      S.listing = (Array.isArray(r) ? r : []).sort((a, b) => (a.type === "dir" ? 0 : 1) - (b.type === "dir" ? 0 : 1) || a.name.localeCompare(b.name));
      S.emptyRepo = false;
    } catch (e) {
      if (e.status === 404 && !dir) { S.listing = []; S.emptyRepo = true; }
      else if (e.status === 404) return loadDir("");
      else throw e;
    }
    renderDir();
  }
  function renderDir() {
    const m = $("#main"), parts = S.dir ? S.dir.split("/") : [];
    let acc = "";
    m.innerHTML = `<div class="wrap">
      <nav class="crumbs"><a href="#" data-d="">${esc(S.repo.name)}</a>${parts.map((p) => { acc += (acc ? "/" : "") + p; return `<span>/</span><a href="#" data-d="${esc(acc)}">${esc(p)}</a>`; }).join("")}</nav>
      <div class="tools">
        <button class="btn btn--sm" id="upHere"><svg viewBox="0 0 24 24"><path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>Upload here</button>
        <button class="btn btn--sm" id="newF"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>New file</button>
        <a class="btn btn--sm" href="${esc(S.repo.html_url)}/tree/${encPath(S.branch)}/${encPath(S.dir)}" target="_blank" rel="noopener">GitHub ↗</a>
      </div>
      ${S.emptyRepo ? `<div class="empty"><h3>This repository is empty</h3><p>Push a ZIP or some files to make the first commit.</p></div>`
      : `<ul class="rows">${S.dir ? `<li class="tap dir" data-d="${esc(parts.slice(0, -1).join("/"))}">${ICO_DIR}<span class="p"><b>..</b></span></li>` : ""}
        ${S.listing.map((x) => x.type === "dir"
          ? `<li class="tap dir" data-d="${esc(x.path)}">${ICO_DIR}<span class="p"><b>${esc(x.name)}</b></span></li>`
          : `<li class="tap" data-f="${esc(x.path)}" data-sha="${esc(x.sha)}">${ICO_FILE}<span class="p"><b>${esc(x.name)}</b></span><span class="sz">${fmtSize(x.size || 0)}</span></li>`).join("")}
        ${!S.listing.length ? `<li class="muted">Empty folder</li>` : ""}</ul>`}</div>`;
    $$("[data-d]", m).forEach((a) => (a.onclick = (e) => { e.preventDefault(); busy("Loading…", () => loadDir(a.dataset.d)); }));
    $$("[data-f]", m).forEach((li) => (li.onclick = () => busy("Opening…", () => openFile(li.dataset.f, li.dataset.sha))));
    $("#newF").onclick = newFile;
    $("#upHere").onclick = () => {
      S.opts.mode = "folder"; S.opts.folder = S.dir; S.opts.mirror = false; saveOpts();
      $('#tabs [data-tab="upload"]').click();
      setTimeout(() => { const p = $("#pick"); if (p) p.click(); }, 300);
    };
    m.scrollTop = 0;
  }
  async function openFile(path, sha) {
    const blob = await gh(`/repos/${R()}/git/blobs/${sha}`);
    const bytes = bytesFromB64(blob.content || ""), bin = isBinary(bytes);
    let text = "", crlf = false;
    if (!bin) { text = new TextDecoder().decode(bytes); crlf = text.includes("\r\n"); if (crlf) text = text.replace(/\r\n/g, "\n"); }
    S.file = { path, sha, bytes, bin, text, crlf, dirty: false, isNew: false };
    renderEditor();
  }
  function renderEditor() {
    const f = S.file, m = $("#main"), [dir, name] = splitPath(f.path);
    const ext = name.split(".").pop().toLowerCase();
    const img = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", avif: "image/avif" }[ext];
    let body;
    if (f.bin || img) {
      const url = URL.createObjectURL(new Blob([f.bytes], { type: img || "application/octet-stream" }));
      body = `<div class="preview">${img ? `<img src="${url}" alt="">` : `<p class="muted">Binary file · ${fmtSize(f.bytes.length)}</p>`}
        <div class="tools" style="justify-content:center"><a class="btn btn--sm" href="${url}" download="${esc(name)}">Download</a>
        <label class="btn btn--sm">Replace…<input type="file" id="repIn" hidden></label></div></div>`;
    } else body = `<textarea class="ed" id="ed" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="File contents">${esc(f.text)}</textarea>`;
    m.innerHTML = `<div class="edbar"><button class="btn btn--sm" id="back" aria-label="Back">‹</button>
      <span class="t"><b>${esc(name)}</b><small>${esc(dir || "/")} · ${esc(S.branch)}</small></span>
      ${!f.isNew ? `<button class="btn btn--sm btn--danger" id="del">Delete</button>` : ""}
      ${f.bin || img ? "" : `<button class="btn btn--sm btn--go" id="save" ${f.isNew ? "" : "disabled"}>Commit</button>`}</div>${body}`;
    $("#back").onclick = async () => {
      if (f.dirty && !await confirmSheet("Discard your edits?", "The file has changes you haven't committed.", "Discard", true)) return;
      busy("Loading…", () => loadDir(S.dir));
    };
    if ($("#del")) $("#del").onclick = deleteFile;
    const ed = $("#ed");
    if (ed) {
      if (f.isNew) setTimeout(() => ed.focus(), 60);
      ed.oninput = () => { f.text = ed.value; f.dirty = true; $("#save").disabled = false; };
      ed.onkeydown = (e) => {
        if (e.key === "Tab") { e.preventDefault(); ed.setRangeText("\t", ed.selectionStart, ed.selectionEnd, "end"); ed.oninput(); }
        if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); saveFile(); }
      };
      $("#save").onclick = saveFile;
    }
    const rep = $("#repIn");
    if (rep) rep.onchange = async () => {
      const file = rep.files[0]; if (!file) return;
      const v = await ask("Replace " + name, [{ id: "msg", label: "Commit summary", value: "Update " + name }], "Commit & push");
      if (!v) return;
      await busy("Pushing…", async () => {
        await commitFiles([{ path: f.path, bytes: new Uint8Array(await file.arrayBuffer()) }], [], v.msg || "Update " + name, (a, b, t) => busyMsg(t));
        toast("Pushed to " + S.branch, "ok"); await loadDir(S.dir);
      });
    };
    m.scrollTop = 0;
  }
  async function saveFile() {
    const f = S.file, name = f.path.split("/").pop();
    const v = await ask(f.isNew ? "Create " + name : "Commit changes", [
      { id: "msg", label: "Summary", value: (f.isNew ? "Create " : "Update ") + name },
      { id: "desc", label: "Description (optional)", type: "area" }], "Commit & push");
    if (!v || !v.msg.trim()) return;
    const text = f.crlf ? f.text.replace(/\n/g, "\r\n") : f.text;
    await busy("Pushing…", async () => {
      await commitFiles([{ path: f.path, bytes: new TextEncoder().encode(text) }], [], v.msg.trim() + (v.desc.trim() ? "\n\n" + v.desc.trim() : ""), (a, b, t) => busyMsg(t));
      f.dirty = false; toast("Committed and pushed to " + S.branch, "ok"); await loadDir(S.dir);
    });
  }
  async function deleteFile() {
    const f = S.file, name = f.path.split("/").pop();
    if (!await confirmSheet("Delete " + name + "?", `This commits the deletion of <code>${esc(f.path)}</code> to <b>${esc(S.branch)}</b>. You can get it back from History on GitHub.`, "Delete & push", true)) return;
    await busy("Deleting…", async () => { await commitFiles([], [f.path], "Delete " + name, (a, b, t) => busyMsg(t)); toast("Deleted " + name, "ok"); await loadDir(S.dir); });
  }
  async function newFile() {
    const v = await ask("New file", [{ id: "name", label: "File name (folders allowed)", ph: "notes/todo.md" }], "Create", `In <code>/${esc(S.dir)}</code>`);
    if (!v || !v.name.trim()) return;
    const path = (S.dir ? S.dir + "/" : "") + v.name.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (GP.unsafe(path)) return toast("That name isn't valid.", "err");
    S.file = { path, sha: null, bytes: new Uint8Array(), bin: false, text: "", crlf: false, dirty: true, isNew: true };
    renderEditor();
  }

  /* ═════════ HISTORY TAB ═════════ */
  async function loadHistory(more) {
    if (!more) { S.commits = []; S.page = 1; } else S.page++;
    try {
      const r = await gh(`/repos/${R()}/commits?sha=${encodeURIComponent(S.branch)}&per_page=40&page=${S.page}`);
      S.commits = S.commits.concat(r); S.more = r.length === 40;
    } catch (e) { if (e.status === 409) { S.commits = []; S.more = false; } else throw e; }
    renderHistory();
  }
  function renderHistory() {
    const m = $("#main");
    if (!S.commits.length) { m.innerHTML = `<div class="empty"><h3>No commits yet</h3><p>Push something and it shows up here.</p></div>`; return; }
    m.innerHTML = `<div class="wrap"><h2 class="title">History</h2><p class="sub">${esc(S.branch)}</p><ul class="rows" id="hl">${S.commits.map((c) => `<li class="tap commitrow" data-c="${esc(c.sha)}">
        ${c.author && c.author.avatar_url ? `<img class="av" alt="" src="${esc(c.author.avatar_url)}&s=56">` : `<span class="av"></span>`}
        <span class="p"><b>${esc(c.commit.message.split("\n")[0])}</b><small>${esc(c.author ? c.author.login : c.commit.author.name)} · ${ago(c.commit.author.date)} · ${esc(c.sha.slice(0, 7))}</small></span></li>`).join("")}</ul>
      ${S.more ? `<button class="more" id="moreC">Load older commits</button>` : ""}</div>`;
    $("#hl").onclick = (e) => { const li = e.target.closest("[data-c]"); if (li) busy("Loading commit…", () => showCommit(li.dataset.c)); };
    if ($("#moreC")) $("#moreC").onclick = () => busy("Loading…", () => loadHistory(true));
  }
  async function showCommit(sha) {
    const c = await gh(`/repos/${R()}/commits/${sha}`), m = $("#main");
    const st = { added: "a", modified: "m", removed: "d", renamed: "r" };
    const diff = (t) => t.split("\n").map((l) => `<div class="${l.startsWith("@@") ? "hunk" : l[0] === "+" ? "add" : l[0] === "-" ? "del" : ""}">${esc(l) || " "}</div>`).join("");
    const [title, ...rest] = c.commit.message.split("\n");
    m.innerHTML = `<div class="edbar"><button class="btn btn--sm" id="backH" aria-label="Back">‹</button>
        <span class="t"><b>${esc(title)}</b><small>${esc(c.commit.author.name)} · ${new Date(c.commit.author.date).toLocaleString()} · ${esc(sha.slice(0, 7))}</small></span>
        <a class="btn btn--sm" href="${esc(c.html_url)}" target="_blank" rel="noopener">↗</a></div>
      <div class="wrap" style="padding-bottom:8px">${rest.join("\n").trim() ? `<p style="white-space:pre-wrap;margin-top:0">${esc(rest.join("\n").trim())}</p>` : ""}
        <div class="stats"><span class="pill">${c.files.length} file${c.files.length === 1 ? "" : "s"}</span><span class="pill a">+${c.stats.additions}</span><span class="pill d">−${c.stats.deletions}</span></div></div>
      ${c.files.map((f) => `<div class="fhead"><span class="st ${st[f.status] || "m"}">${{ a: "+", m: "•", d: "−", r: "→" }[st[f.status] || "m"]}</span>${esc(f.previous_filename ? f.previous_filename + " → " : "")}${esc(f.filename)}</div>
        ${f.patch ? `<div class="diff">${diff(f.patch)}</div>` : `<p class="muted" style="padding:10px 14px;margin:0;font-size:13px">No text diff (binary or very large file).</p>`}`).join("")}`;
    $("#backH").onclick = renderHistory; m.scrollTop = 0;
  }

  /* ───────── boot ───────── */
  window.addEventListener("beforeunload", (e) => {
    if ((S.file && S.file.dirty) || S.busy) { e.preventDefault(); e.returnValue = ""; }
  });
  showLock();
})();
