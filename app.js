/* Strength Tracker: a small shared gym log.
   Plain JavaScript, no build step. Data lives in Supabase (see supabase-setup.sql). */
(function () {
  "use strict";

  const cfg = window.APP_CONFIG || {};
  const app = document.getElementById("app");
  const topbar = document.getElementById("topbar");

  const configured = cfg.SUPABASE_URL && !cfg.SUPABASE_URL.startsWith("PASTE");
  if (!configured) {
    app.innerHTML = `<div class="card"><h1>Almost ready</h1>
      <p>The app isn't connected to its database yet. Add the Supabase details to <code>config.js</code>.</p></div>`;
    return;
  }

  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const state = { user: null, me: null, profiles: [], machines: [], gyms: [], gymsReady: false, recovery: false };
  let cleanup = null; // stops the camera etc. when leaving a page

  // ---------- small helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (sel, root = app) => root.querySelector(sel);
  const fmtLb = (n) => `${Number(n).toLocaleString("en-CA", { maximumFractionDigits: 1 })} lb`;
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const fmtDay = (s, withYear) => {
    const d = parseDay(s);
    const opts = { month: "short", day: "numeric" };
    if (withYear || d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString("en-CA", opts);
  };
  const daysAgo = (s) => Math.round((parseDay(todayStr()) - parseDay(s)) / 86400000);
  const relDay = (s) => { const n = daysAgo(s); return n === 0 ? "today" : n === 1 ? "yesterday" : n < 7 ? `${n} days ago` : fmtDay(s); };
  // Estimated one-rep max (Epley). Lets us compare "100 lb x 12" with "110 lb x 8" fairly.
  const strength = (e) => Number(e.weight_lbs) * (1 + e.reps / 30);
  const pct = (a, b) => (a > 0 ? ((b - a) / a) * 100 : 0);
  const fmtPct = (p) => `${p > 0 ? "+" : ""}${Math.round(p)}%`;
  const fmtPct1 = (p) => `${p > 0 ? "+" : ""}${Math.abs(p) < 10 ? p.toFixed(1) : Math.round(p)}%`;

  // Close the iPhone keyboard. If a focused box disappears while the keyboard is open,
  // Safari can leave the page scrolled somewhere odd.
  function blurInput() { const a = document.activeElement; if (a && a !== document.body && a.blur) a.blur(); }

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2600);
  }
  function fail(err, where) {
    console.error(where, err);
    toast((err && err.message) || "Something went wrong. Check your connection and try again.");
  }

  const personIndex = (id) => Math.max(0, state.profiles.findIndex((p) => p.id === id));
  const personColor = (id) => `var(--s${(personIndex(id) % 8) + 1})`;
  const personName = (id) => (state.profiles.find((p) => p.id === id) || {}).display_name || "Someone";
  const machineById = (id) => state.machines.find((m) => m.id === id);
  const machineLabel = (m) => (m ? `${m.name}${m.number ? ` · #${m.number}` : ""}` : "Machine");
  const isDumbbell = (m) => !!m && m.kind === "dumbbell";
  // Dumbbell weights are logged per dumbbell (the number printed on one dumbbell).
  const fmtW = (m, n) => `${fmtLb(n)}${isDumbbell(m) ? " each" : ""}`;
  // ---------- gyms (GoodLife locations) ----------
  // Sticker numbers and QR codes differ per club, so machines belong to a gym. Dumbbell
  // exercises are the same everywhere. If the gyms update hasn't been run in Supabase yet
  // (state.gymsReady false), the app behaves as before: one shared list of machines.
  const gymById = (id) => state.gyms.find((g) => g.id === id);
  const myGym = () => (state.gymsReady && state.me ? gymById(state.me.gym_id) || null : null);
  const needGym = () => state.gymsReady && !myGym();
  const atMyGym = (m) => !!m && (isDumbbell(m) || !state.gymsReady || m.gym_id === (myGym() || {}).id);
  const machinesHere = () => state.machines.filter((m) => !isDumbbell(m) && atMyGym(m));
  // <option> list for a numeric dropdown, e.g. sets 1–10. Keeps an unusual saved value selectable.
  const numOpts = (from, to, val) => {
    const nums = []; for (let i = from; i <= to; i++) nums.push(i);
    if (val != null && !nums.includes(Number(val))) nums.push(Number(val));
    return nums.sort((a, b) => a - b).map((n) => `<option value="${n}"${Number(val) === n ? " selected" : ""}>${n}</option>`).join("");
  };
  const OTHER = "__other";
  // A dropdown of common names plus "Other…", which reveals a text box for anything else.
  const namePicker = (id, names, placeholder) => `
    <select id="${id}-sel"><option value="">Choose…</option>${names.map((n) => `<option>${esc(n)}</option>`).join("")}<option value="${OTHER}">Other (type a name)…</option></select>
    <input id="${id}" maxlength="60" placeholder="${esc(placeholder)}" autocomplete="off" hidden style="margin-top:8px">`;
  const wireNamePicker = (id) => {
    const sel = $(`#${id}-sel`), inp = $(`#${id}`);
    sel.onchange = () => { inp.hidden = sel.value !== OTHER; if (!inp.hidden) inp.focus(); };
    return () => (sel.value === OTHER ? inp.value.trim() : sel.value);
  };
  async function setMyGym(gymId) {
    const { error } = await sb.from("profiles").update({ gym_id: gymId }).eq("id", state.user.id);
    if (error) throw error;
    await loadShared();
  }
  async function addGym() {
    const name = (window.prompt("Name of the GoodLife location (e.g. GoodLife Oakville Trafalgar)") || "").trim().slice(0, 80);
    if (!name) return null;
    const existing = state.gyms.find((g) => g.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing.id;
    const { data, error } = await sb.from("gyms").insert({ name, created_by: state.user.id }).select().single();
    if (error) throw error;
    return data.id;
  }
  // Gym dropdown. The last option adds a new location.
  const gymSelect = (id) => `<select id="${id}">
      ${myGym() ? "" : `<option value="" selected>Choose your GoodLife location…</option>`}
      ${state.gyms.map((g) => `<option value="${g.id}"${myGym() && myGym().id === g.id ? " selected" : ""}>${esc(g.name)}</option>`).join("")}
      <option value="${OTHER}">+ Add another GoodLife location…</option></select>`;
  const wireGymSelect = (id, after) => {
    const sel = $(`#${id}`);
    sel.onchange = async () => {
      try {
        let gid = sel.value;
        if (gid === OTHER) gid = await addGym();
        if (!gid) { sel.value = myGym() ? myGym().id : ""; return; }
        await setMyGym(gid);
        toast(`Gym: ${(myGym() || {}).name || ""}`);
        after();
      } catch (e) { fail(e, "gym"); sel.value = myGym() ? myGym().id : ""; }
    };
  };

  const photoUrl = (m) => (m && m.photo_path ? sb.storage.from(PHOTO_BUCKET).getPublicUrl(m.photo_path).data.publicUrl : "");
  // Small picture shown next to a machine in lists: its photo, or a dumbbell icon.
  const thumb = (m) => m && m.photo_path ? `<img class="thumb" src="${esc(photoUrl(m))}" alt="" loading="lazy">`
    : isDumbbell(m) ? `<span class="thumb icon" aria-hidden="true">${DB_ICON}</span>`
    : `<span class="thumb sticker" aria-hidden="true">${m.number ? esc(m.number) : "?"}</span>`;
  const DB_ICON = `<svg viewBox="0 0 24 24"><path d="M6.5 6.5v11M3.5 9v6M17.5 6.5v11M20.5 9v6M6.5 12h11"/></svg>`;
  const PHOTO_BUCKET = "machine-photos";

  // Shrink a camera photo (often 4+ MB) to a small JPEG before uploading, then store it.
  async function uploadPhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("Couldn't read that photo. Try taking it again.")); i.src = url; });
      const max = 1280, scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.82));
      if (!blob) throw new Error("Couldn't prepare that photo. Try again.");
      const id = (crypto.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const path = `${id}.jpg`;
      const { error } = await sb.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
      if (error) throw error;
      return path;
    } finally { URL.revokeObjectURL(url); }
  }

  // ---------- data ----------
  async function loadShared() {
    const [p, m, g] = await Promise.all([
      sb.from("profiles").select("*").order("created_at"),
      sb.from("machines").select("*").order("name"),
      sb.from("gyms").select("*").order("name"),
    ]);
    if (p.error) throw p.error;
    if (m.error) throw m.error;
    state.profiles = p.data; state.machines = m.data;
    state.gymsReady = !g.error; state.gyms = g.error ? [] : g.data;
    state.me = state.profiles.find((x) => x.id === state.user.id) || null;
  }

  // Supabase returns at most 1000 rows per request, so read in pages.
  async function fetchEntries(filter) {
    const out = []; const size = 1000;
    for (let from = 0; ; from += size) {
      let q = sb.from("entries").select("*").order("performed_on", { ascending: true }).order("created_at", { ascending: true }).range(from, from + size - 1);
      if (filter) q = filter(q);
      const { data, error } = await q;
      if (error) throw error;
      out.push(...data);
      if (data.length < size) return out;
    }
  }

  // One point per person per day: their strongest set that day.
  function sessions(entries) {
    const byKey = new Map();
    for (const e of entries) {
      const k = `${e.user_id}|${e.machine_id}|${e.performed_on}`;
      const cur = byKey.get(k);
      if (!cur || strength(e) > strength(cur)) byKey.set(k, e);
    }
    return [...byKey.values()].sort((a, b) => a.performed_on.localeCompare(b.performed_on));
  }

  function progressOf(list) { // list: sessions for one person on one machine, oldest first
    if (!list.length) return null;
    const first = list[0], last = list[list.length - 1];
    const prev = list.length > 1 ? list[list.length - 2] : null;
    const best = list.reduce((a, b) => (strength(b) > strength(a) ? b : a));
    return {
      first, last, prev, best, visits: list.length,
      change: list.length > 1 ? pct(strength(first), strength(last)) : null,
      sinceLast: prev ? pct(strength(prev), strength(last)) : null,
    };
  }

  function trendBadge(p) {
    if (p == null) return `<span class="pill">first visit</span>`;
    const cls = p > 0.5 ? "up" : p < -0.5 ? "down" : "";
    const arrow = p > 0.5 ? "▲" : p < -0.5 ? "▼" : "■";
    return `<span class="pill ${cls}">${arrow} ${fmtPct(p)}</span>`;
  }

  // ---------- routing ----------
  function route() {
    if (cleanup) { try { cleanup(); } catch (_) {} cleanup = null; }
    blurInput();
    window.scrollTo(0, 0);
    if (state.recovery) return viewNewPassword();
    if (!state.user) { topbar.hidden = true; return viewAuth(); }
    if (!state.me) { topbar.hidden = true; return viewName(); }
    topbar.hidden = false;

    const hash = location.hash.replace(/^#\/?/, "");
    const [path, query] = hash.split("?");
    const params = new URLSearchParams(query || "");
    const parts = path.split("/").filter(Boolean);
    const nav = parts[0] === "people" || parts[0] === "p" ? "people" : parts[0] === "me" ? "me" : parts[0] === "stats" ? "stats" : "home";
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on", a.dataset.nav === nav));

    const views = {
      "": viewHome, scan: viewScan, find: () => viewFind(params.get("num")),
      new: () => viewNewMachine(params.get("qr"), params.get("num")), free: viewFree,
      m: () => viewMachine(parts[1]), people: viewPeople, stats: () => viewStats(parts[1]), p: () => viewPerson(parts[1]), me: viewMe,
    };
    const v = views[parts[0] || ""] || viewHome;
    Promise.resolve(v()).catch((e) => { fail(e, "view"); app.innerHTML = `<div class="card"><p>Couldn't load this page.</p><a class="btn secondary" href="#/">Back home</a></div>`; });
  }
  window.addEventListener("hashchange", route);
  const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

  // ---------- sign in ----------
  function viewAuth(mode = "in") {
    app.innerHTML = `
      <div class="center" style="margin-top:28px">
        <img src="icons/icon-192.png" alt="" width="72" height="72" style="border-radius:16px">
        <h1>Strength Tracker</h1>
        <p class="muted">Log your lifts. Watch the group get stronger.</p>
      </div>
      <div class="card">
        <div class="tabs"><button data-mode="in" class="${mode === "in" ? "on" : ""}">Sign in</button><button data-mode="up" class="${mode === "up" ? "on" : ""}">Create account</button></div>
        <form id="f" autocomplete="on">
          ${mode === "up" ? `<label for="name">Your first name (what friends will see)</label><input id="name" required maxlength="40" autocomplete="given-name">` : ""}
          <label for="email">Email</label><input id="email" type="email" required autocomplete="email" inputmode="email" autocapitalize="off">
          <label for="pw">Password ${mode === "up" ? "(at least 6 characters)" : ""}</label>
          <input id="pw" type="password" required minlength="6" autocomplete="${mode === "up" ? "new-password" : "current-password"}">
          <p class="err" id="err"></p>
          <button type="submit">${mode === "up" ? "Create account" : "Sign in"}</button>
        </form>
        ${mode === "in" ? `<p class="center"><button class="link" id="forgot">Forgot password?</button></p>` : ""}
      </div>`;
    app.querySelectorAll("[data-mode]").forEach((b) => b.onclick = () => viewAuth(b.dataset.mode));
    const err = $("#err");
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault(); err.textContent = "";
      const btn = $("button[type=submit]"); btn.disabled = true;
      const email = $("#email").value.trim(), password = $("#pw").value;
      try {
        if (mode === "up") {
          const name = $("#name").value.trim();
          const { data, error } = await sb.auth.signUp({ email, password, options: { data: { display_name: name } } });
          if (error) throw error;
          if (!data.session) { err.textContent = "Check your email to confirm your account, then sign in here."; btn.disabled = false; return; }
        } else {
          const { error } = await sb.auth.signInWithPassword({ email, password });
          if (error) throw error;
        }
      } catch (e) {
        err.textContent = /invalid login/i.test(e.message) ? "Email or password is wrong." : e.message;
        btn.disabled = false;
      }
    };
    const forgot = $("#forgot");
    if (forgot) forgot.onclick = async () => {
      const email = $("#email").value.trim();
      if (!email) { err.textContent = "Type your email above first, then tap Forgot password."; return; }
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      err.textContent = error ? error.message : "If that email has an account, a reset link is on its way.";
    };
  }

  function viewNewPassword() {
    topbar.hidden = true;
    app.innerHTML = `<div class="card"><h1>Choose a new password</h1>
      <form id="f"><label for="pw">New password</label><input id="pw" type="password" minlength="6" required autocomplete="new-password">
      <p class="err" id="err"></p><button>Save password</button></form></div>`;
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const { error } = await sb.auth.updateUser({ password: $("#pw").value });
      if (error) { $("#err").textContent = error.message; return; }
      state.recovery = false; toast("Password updated"); go("#/");
    };
  }

  function viewName() {
    const suggested = (state.user.user_metadata || {}).display_name || "";
    app.innerHTML = `<div class="card" style="margin-top:28px"><h1>Welcome!</h1>
      <p class="muted">What name should your friends see?</p>
      <form id="f"><label for="name">First name</label><input id="name" required maxlength="40" value="${esc(suggested)}" autocomplete="given-name">
      <p class="err" id="err"></p><button>Continue</button></form></div>`;
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const { error } = await sb.from("profiles").upsert({ id: state.user.id, display_name: $("#name").value.trim() });
      if (error) { $("#err").textContent = error.message; return; }
      await loadShared(); route();
    };
  }

  // ---------- home ----------
  async function viewHome() {
    const gym = myGym();
    const here = machinesHere();
    const bells = state.machines.filter(isDumbbell);
    app.innerHTML = `
      <div class="hello"><h1>Hi ${esc(state.me.display_name)}</h1>
      ${state.gymsReady ? `<label for="gym" class="gym-pick"><span class="sr">Gym I'm at</span>${gymSelect("gym")}</label>` : ""}</div>
      ${needGym() ? `<div class="card"><p><b>Choose your GoodLife location above.</b> Sticker numbers are different at every club, so the app needs to know which one you're at.</p></div>` : `
      <a class="scan-hero" href="#/scan">
        <span class="sticker big" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4M4 12h16"/></svg></span>
        <span><b>Scan a machine</b><span>Aim at the red GoodLife sticker</span></span>
      </a>
      <div class="alt-find">
      <form id="numf" class="numrow">
        <label for="num">Sticker number</label>
        <input id="num" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="071">
        <button class="secondary">Go</button>
      </form>
      ${here.length || bells.length ? `<label for="pick" class="sr">Pick from the list</label>
      <select id="pick"><option value="">Or pick a machine from the list…</option>
        ${here.length ? `<optgroup label="Machines${gym ? ` at ${esc(gym.name)}` : ""}">${here.map((m) => `<option value="${m.id}">${esc(machineLabel(m))}</option>`).join("")}</optgroup>` : ""}
        ${bells.length ? `<optgroup label="Dumbbells">${bells.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</optgroup>` : ""}
      </select>` : ""}
      <a class="btn secondary" href="#/free"><span class="ico" aria-hidden="true">${DB_ICON}</span>Dumbbells (free weights)</a></div>`}
      <div id="mine"><p class="muted center pad">Loading…</p></div>`;
    if (state.gymsReady) wireGymSelect("gym", () => route());
    if (needGym()) { $("#mine").innerHTML = ""; return; }
    $("#numf").onsubmit = (ev) => { ev.preventDefault(); const n = $("#num").value.trim(); if (n) go(`#/find?num=${encodeURIComponent(n)}`); };
    const pick = $("#pick"); if (pick) pick.onchange = () => { if (pick.value) go(`#/m/${pick.value}`); };

    const all = sessions(await fetchEntries());
    const mine = all.filter((e) => e.user_id === state.user.id);
    const myMachines = new Map();
    for (const e of mine) { if (!myMachines.has(e.machine_id)) myMachines.set(e.machine_id, []); myMachines.get(e.machine_id).push(e); }
    const myRows = [...myMachines.entries()]
      .map(([id, list]) => ({ m: machineById(id), p: progressOf(list) }))
      .filter((r) => r.m && atMyGym(r.m))
      .sort((a, b) => b.p.last.performed_on.localeCompare(a.p.last.performed_on));
    const others = here.filter((m) => !myMachines.has(m.id));
    const recent = all.slice(-12).reverse();

    $("#mine").innerHTML = `
      <h2>Your machines</h2>
      ${myRows.length ? `<div class="card" style="padding:4px 14px"><ul class="list">${myRows.map((r) => `
        <li><a href="#/m/${r.m.id}"><span class="withthumb">${thumb(r.m)}<span><div>${esc(r.m.name)}</div><div class="sub">${fmtW(r.m, r.p.last.weight_lbs)} × ${r.p.last.reps} · ${relDay(r.p.last.performed_on)}</div></span></span>
        <span class="chev">${trendBadge(r.p.change)}</span></a></li>`).join("")}</ul></div>`
        : `<div class="card"><p>No workouts here yet. Tap <b>Scan a machine</b> and point your camera at the red GoodLife sticker.</p></div>`}
      ${others.length ? `<h2>Other machines the group uses here</h2><div class="card" style="padding:4px 14px"><ul class="list">${others.map((m) => `
        <li><a href="#/m/${m.id}"><span class="withthumb">${thumb(m)}<span>${esc(m.name)}</span></span><span class="sub chev">${m.number ? "#" + esc(m.number) : ""}</span></a></li>`).join("")}</ul></div>` : ""}
      ${recent.length ? `<h2>Latest from the group</h2><div class="card" style="padding:4px 14px"><ul class="list">${recent.map((e) => `
        <li><a href="#/m/${e.machine_id}"><span><div><span class="swatch" style="background:${personColor(e.user_id)}"></span>${esc(personName(e.user_id))} · ${esc((machineById(e.machine_id) || {}).name || "")}</div>
        <div class="sub">${fmtW(machineById(e.machine_id), e.weight_lbs)} × ${e.reps} reps, ${e.sets} sets</div></span><span class="sub">${relDay(e.performed_on)}</span></a></li>`).join("")}</ul></div>` : ""}`;
  }

  // ---------- scanning ----------
  function isHoistCode(text) { return /goo\.gl\/yB09d|hoistfitness/i.test(text); }

  async function viewScan() {
    if (needGym()) { toast("Choose your gym first"); return go("#/"); }
    app.innerHTML = `
      <h1>Scan a machine</h1>
      <p class="muted">Point the camera at the <b>red GoodLife sticker</b> (the one with the 3-digit number).</p>
      <div class="scanner"><video id="v" playsinline muted autoplay></video><div class="frame"></div></div>
      <p class="err" id="err"></p>
      <form id="numf" class="row">
        <input id="num" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="Won't scan? Type the number" aria-label="Sticker number">
        <button class="secondary" style="flex:0 0 auto;width:auto;margin:0">Go</button>
      </form>`;
    $("#numf").onsubmit = (ev) => { ev.preventDefault(); const n = $("#num").value.trim(); if (n) go(`#/find?num=${encodeURIComponent(n)}`); };

    const video = $("#v"), err = $("#err");
    let stream = null, raf = 0, stopped = false, lastWarn = 0;
    cleanup = () => { stopped = true; cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach((t) => t.stop()); };

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      err.textContent = "This browser can't use the camera here. Type the sticker number instead."; return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
    } catch (e) {
      err.textContent = e.name === "NotAllowedError"
        ? "Camera access was blocked. On iPhone: Settings › Safari › Camera › Allow, then try again. Or type the number below."
        : "Couldn't start the camera. Type the sticker number below instead.";
      return;
    }
    if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
    video.srcObject = stream;
    await video.play().catch(() => {});

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const tick = () => {
      if (stopped) return;
      if (video.readyState >= 2 && video.videoWidth) {
        const scale = Math.min(1, 800 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = window.jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
        if (code && code.data) {
          const text = code.data.trim();
          if (isHoistCode(text)) {
            if (Date.now() - lastWarn > 2500) { lastWarn = Date.now(); err.textContent = "That's the white Hoist code. Scan the red GoodLife sticker instead."; }
          } else {
            if (navigator.vibrate) navigator.vibrate(60);
            cleanup(); cleanup = null;
            return handleScan(text);
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
  }

  async function handleScan(text) {
    await loadShared();
    if (needGym()) { toast("Choose your gym first"); return go("#/"); }
    const m = machinesHere().find((x) => x.qr_code === text);
    if (m) return go(`#/m/${m.id}`);
    go(`#/new?qr=${encodeURIComponent(text)}`);
  }

  async function viewFind(num) {
    const n = String(num || "").replace(/\D/g, "");
    if (!n) return go("#/");
    await loadShared();
    if (needGym()) { toast("Choose your gym first"); return go("#/"); }
    const m = machinesHere().find((x) => x.number === n || (x.number && Number(x.number) === Number(n)));
    if (m) return go(`#/m/${m.id}`);
    go(`#/new?num=${encodeURIComponent(n)}`);
  }

  const COMMON = ["Chest Press", "Shoulder Press", "Lat Pulldown", "Seated Row", "Leg Press", "Leg Extension", "Seated Leg Curl", "Lying Leg Curl",
    "Pec Fly / Rear Delt", "Biceps Curl", "Triceps Extension", "Triceps Press", "Ab Crunch", "Back Extension", "Hip Abductor", "Hip Adductor",
    "Calf Raise", "Glute Kickback", "Assisted Chin / Dip", "Smith Machine", "Cable Crossover"];

  function viewNewMachine(qr, num) {
    app.innerHTML = `
      <h1>New machine</h1>
      <p class="muted">Nobody in the group has used this one${myGym() ? ` at <b>${esc(myGym().name)}</b>` : ""} yet. Name it once and everyone will get it automatically next time.</p>
      <form id="f" class="card">
        <label for="num">Number on the red GoodLife sticker</label>
        <input id="num" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="e.g. 071" value="${esc(num || "")}">
        <label for="name">Machine name</label>
        ${namePicker("name", COMMON, "e.g. Hoist ROC-IT Shoulder Press")}
        <label>Photo of the machine <span class="small">(handy if you can't find its name)</span></label>
        ${photoPicker()}
        ${qr ? `<p class="small muted" style="margin-top:10px">✓ Sticker scanned</p>` : ""}
        <p class="err" id="err"></p>
        <button id="save">Save machine</button>
      </form>`;
    if (!num) $("#num").focus();
    const nameOf = wireNamePicker("name");
    const photo = wirePhotoPicker();
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const number = $("#num").value.replace(/\D/g, "") || null;
      let name = nameOf();
      if (!name && !photo.file()) { $("#err").textContent = "Pick a name, or take a photo of the machine if you don't know its name."; return; }
      blurInput();
      if (!name) name = number ? `Machine #${number}` : "Unnamed machine";
      const btn = $("#save"); btn.disabled = true; btn.textContent = photo.file() ? "Uploading photo…" : "Saving…";
      try {
        await loadShared();
        // Someone may already have added this machine by typing its number.
        const existing = number && machinesHere().find((x) => x.number === number);
        if (existing) {
          if (qr && !existing.qr_code) await sb.from("machines").update({ qr_code: qr }).eq("id", existing.id);
          if (photo.file() && !existing.photo_path) await sb.from("machines").update({ photo_path: await uploadPhoto(photo.file()) }).eq("id", existing.id);
          await loadShared();
          toast(`That's ${existing.name}, already in the app`);
          return go(`#/m/${existing.id}`);
        }
        const photo_path = photo.file() ? await uploadPhoto(photo.file()) : null;
        const { data, error } = await sb.from("machines").insert({ name, number, qr_code: qr || null, photo_path, created_by: state.user.id, ...(state.gymsReady && myGym() ? { gym_id: myGym().id } : {}) }).select().single();
        if (error) throw error;
        await loadShared();
        go(`#/m/${data.id}`);
      } catch (e) { $("#err").textContent = e.message; btn.disabled = false; btn.textContent = "Save machine"; }
    };
  }

  // A "take a photo" button. On iPhone, capture="environment" opens the back camera
  // (the user can also pick from their photo library).
  function photoPicker() {
    return `<div class="photo-pick"><img id="ph-prev" alt="" hidden>
      <label class="btn secondary" for="ph" style="margin-top:0;color:var(--text);font-size:17px">📷 <span id="ph-lbl">Take a photo</span></label>
      <input id="ph" type="file" accept="image/*" capture="environment" hidden></div>`;
  }
  function wirePhotoPicker() {
    let file = null;
    const input = $("#ph"), prev = $("#ph-prev");
    input.onchange = () => {
      file = input.files && input.files[0] || null;
      if (prev.src) URL.revokeObjectURL(prev.src);
      prev.hidden = !file; if (file) prev.src = URL.createObjectURL(file);
      $("#ph-lbl").textContent = file ? "Retake photo" : "Take a photo";
    };
    return { file: () => file };
  }

  // ---------- dumbbells (free weights, no machine or sticker) ----------
  const DUMBBELL_COMMON = ["Dumbbell Curl", "Hammer Curl", "Shoulder Press", "Lateral Raise", "Front Raise", "Bench Press", "Incline Bench Press",
    "Chest Fly", "One-Arm Row", "Bent-Over Row", "Triceps Extension", "Triceps Kickback", "Shrug", "Goblet Squat", "Lunge",
    "Romanian Deadlift", "Rear Delt Fly", "Concentration Curl", "Pullover", "Step-Up"];

  function viewFree() {
    const list = state.machines.filter(isDumbbell);
    const fresh = DUMBBELL_COMMON.filter((n) => !list.some((m) => m.name.toLowerCase() === n.toLowerCase()));
    app.innerHTML = `
      <h1>Dumbbells</h1>
      <p class="muted">Free-weight exercises don't have a sticker, and they're the same at every gym.</p>
      ${list.length ? `<div class="card"><label for="pick" style="margin-top:0">Pick an exercise</label>
        <select id="pick"><option value="">Choose…</option>${list.map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("")}</select></div>` : ""}
      <form id="f" class="card">
        <h2 style="margin-top:0">Add a dumbbell exercise</h2>
        <label for="name-sel">Exercise</label>
        ${namePicker("name", fresh, "e.g. Zottman Curl")}
        <p class="small muted">You'll log the weight of <b>one</b> dumbbell (the number printed on it).</p>
        <p class="err" id="err"></p>
        <button>Add exercise</button>
      </form>`;
    const pick = $("#pick"); if (pick) pick.onchange = () => { if (pick.value) go(`#/m/${pick.value}`); };
    const nameOf = wireNamePicker("name");
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const name = nameOf(); if (!name) { $("#err").textContent = "Choose an exercise, or pick Other and type one."; return; }
      blurInput();
      const btn = $("#f button"); btn.disabled = true;
      try {
        await loadShared();
        const existing = state.machines.find((m) => isDumbbell(m) && m.name.toLowerCase() === name.toLowerCase());
        if (existing) return go(`#/m/${existing.id}`);
        const { data, error } = await sb.from("machines").insert({ name, kind: "dumbbell", created_by: state.user.id }).select().single();
        if (error) throw error;
        await loadShared();
        go(`#/m/${data.id}`);
      } catch (e) { $("#err").textContent = e.message; btn.disabled = false; }
    };
  }

  // ---------- machine page ----------
  async function viewMachine(id) {
    let m = machineById(id);
    if (!m) { await loadShared(); m = machineById(id); }
    if (!m) { app.innerHTML = `<div class="card"><p>That machine wasn't found.</p><a class="btn secondary" href="#/">Back home</a></div>`; return; }
    const gym = !isDumbbell(m) && m.gym_id ? gymById(m.gym_id) : null;

    // The page is built once. Saving a set only refreshes the progress, chart and history
    // below the form, so the form stays where it is, ready for the next set.
    app.innerHTML = `
      <div class="mhead">${isDumbbell(m) ? `<span class="sticker big db" aria-label="Dumbbells">${DB_ICON}</span>` : `<span class="sticker big" aria-label="Sticker number">${m.number ? esc(m.number) : "?"}</span>`}
        <div><h1 id="title">${esc(m.name)}</h1>${gym ? `<p class="small muted">${esc(gym.name)}</p>` : isDumbbell(m) ? `<p class="small muted">Dumbbells, any gym</p>` : ""}</div></div>
      ${m.photo_path ? `<img class="machine-photo" src="${esc(photoUrl(m))}" alt="Photo of ${esc(m.name)}">` : ""}
      <p class="chips"><button class="chip" id="rename">Rename</button>${isDumbbell(m) ? "" : `<label class="chip" for="ph">${m.photo_path ? "Change photo" : "Add photo"}</label><input id="ph" type="file" accept="image/*" capture="environment" hidden>`}${m.qr_code || isDumbbell(m) || !atMyGym(m) ? "" : `<a class="chip" href="#/scan">Link sticker QR</a>`}</p>

      <form id="log" class="card">
        <div class="spread"><h2 style="margin:0">Log today</h2></div><p class="small muted lastline" id="lastline"></p>
        <label for="w">${isDumbbell(m) ? "Weight of <b>one</b> dumbbell (lb)" : "Weight (lb)"}</label>
        <div class="row weightrow">
          <button type="button" class="step" data-step="-5" aria-label="Minus 5 pounds">−5</button>
          <input id="w" class="big" inputmode="decimal" required placeholder="0">
          <button type="button" class="step" data-step="5" aria-label="Plus 5 pounds">+5</button>
        </div>
        <div class="row">
          <div><label for="s">Sets</label><select id="s" class="big">${numOpts(1, 10, 3)}</select></div>
          <div><label for="r">Reps</label><select id="r" class="big">${numOpts(1, 30, 10)}</select></div>
        </div>
        <label for="d">Date</label><input id="d" type="date" value="${todayStr()}" max="${todayStr()}">
        <p class="err" id="err"></p>
        <button id="save">Save</button>
        <p class="saved" id="done" hidden></p>
      </form>
      <div id="data"><p class="muted center pad">Loading…</p></div>`;

    $("#rename").onclick = async () => {
      const name = window.prompt("Machine name", m.name);
      if (!name || !name.trim() || name.trim() === m.name) return;
      const { error } = await sb.from("machines").update({ name: name.trim() }).eq("id", m.id);
      if (error) return fail(error, "rename");
      await loadShared(); route();
    };
    const ph = $("#ph");
    if (ph) ph.onchange = async () => {
      const file = ph.files && ph.files[0]; if (!file) return;
      toast("Uploading photo…");
      try {
        const path = await uploadPhoto(file);
        const { error } = await sb.from("machines").update({ photo_path: path }).eq("id", m.id);
        if (error) throw error;
        toast("Photo saved ✓"); await loadShared(); route();
      } catch (e) { fail(e, "photo"); }
    };
    let touched = false; // don't overwrite numbers the user already changed
    app.querySelectorAll("#log input, #log select").forEach((el) => el.addEventListener("input", () => { touched = true; }));
    app.querySelectorAll("[data-step]").forEach((b) => b.onclick = () => {
      touched = true;
      const w = $("#w"); const v = Math.max(0, (parseFloat(w.value) || 0) + Number(b.dataset.step)); w.value = v;
    });

    let best = null;
    const refresh = async () => {
      const raw = await fetchEntries((q) => q.eq("machine_id", id));
      const all = sessions(raw);
      const mine = all.filter((e) => e.user_id === state.user.id);
      const myRaw = raw.filter((e) => e.user_id === state.user.id);
      const last = myRaw[myRaw.length - 1];
      const p = progressOf(mine);
      best = p ? p.best : null;
      $("#lastline").textContent = last ? `Last time: ${fmtW(m, last.weight_lbs)} × ${last.reps}, ${last.sets} sets` : "";
      if (last && !touched) {
        $("#w").value = Number(last.weight_lbs);
        $("#s").innerHTML = numOpts(1, 10, last.sets);
        $("#r").innerHTML = numOpts(1, 30, last.reps);
      }
      $("#data").innerHTML = `
        ${p ? `<div class="card"><h2 style="margin-top:0">Your progress</h2>${progressTiles(p, m)}${verdict(p)}</div>` : ""}
        <div class="card"><h2 style="margin-top:0">Weight over time</h2>
          <p class="small muted">Heaviest weight each visit${isDumbbell(m) ? " (one dumbbell)" : ""}. Tap a point for details.</p>
          <div id="chart"></div></div>
        <div class="card" style="padding:4px 14px 10px"><h2>History</h2><ul class="list" id="hist"></ul></div>`;
      renderChart($("#chart"), all);
      renderHistory($("#hist"), [...raw].reverse(), m, refresh);
    };

    $("#log").onsubmit = async (ev) => {
      ev.preventDefault();
      const weight = parseFloat($("#w").value), sets = parseInt($("#s").value, 10), reps = parseInt($("#r").value, 10);
      const err = $("#err"); err.textContent = "";
      if (!(weight >= 0 && weight <= 2000) || !(sets >= 1 && sets <= 20) || !(reps >= 1 && reps <= 100)) { err.textContent = "Check the weight: type a number of pounds."; return; }
      blurInput();
      const btn = $("#save"); btn.disabled = true;
      const row = { user_id: state.user.id, machine_id: m.id, weight_lbs: weight, sets, reps, performed_on: $("#d").value || todayStr() };
      const { error } = await sb.from("entries").insert(row);
      btn.disabled = false;
      if (error) return fail(error, "save");
      const wasBest = best && strength(row) > strength(best);
      const done = $("#done");
      done.innerHTML = `✓ Saved ${fmtW(m, weight)} × ${reps} reps, ${sets} sets${wasBest ? ". <b>New personal best! 💪</b>" : "."}`;
      done.hidden = false;
      btn.textContent = "Save another";
      touched = true; // keep the numbers just logged, ready for the next set
      $("#log").scrollIntoView({ block: "start", behavior: "smooth" });
      try { await refresh(); } catch (e) { fail(e, "refresh"); }
    };

    window.scrollTo(0, 0);
    await refresh();
  }

  function progressTiles(p, m) {
    const each = isDumbbell(m) ? " each" : "";
    return `<div class="stats">
      <div class="stat"><div class="v">${fmtLb(p.last.weight_lbs)}</div><div class="k">Latest${each} (× ${p.last.reps})</div></div>
      <div class="stat"><div class="v">${fmtLb(p.best.weight_lbs)}</div><div class="k">Best${each} (× ${p.best.reps})</div></div>
      <div class="stat"><div class="v ${p.change > 0.5 ? "up" : p.change < -0.5 ? "down" : ""}">${p.change == null ? "–" : fmtPct(p.change)}</div><div class="k">Strength since ${fmtDay(p.first.performed_on)}</div></div>
      <div class="stat"><div class="v">${p.visits}</div><div class="k">Visits</div></div>
    </div>`;
  }
  function verdict(p) {
    if (p.visits < 2) return `<p class="small muted" style="margin-top:10px">Log a second visit to see if you're improving.</p>`;
    const c = p.change, s = p.sinceLast;
    const line = c > 0.5 ? `Yes, you're getting stronger: up ${Math.round(c)}% since you started.` : c < -0.5 ? `You're ${Math.round(-c)}% below where you started. Keep at it.` : "Holding steady since you started.";
    const vsLast = s > 0.5 ? ` Better than last time (${fmtPct(s)}).` : s < -0.5 ? ` A bit lower than last time (${fmtPct(s)}).` : " Same as last time.";
    return `<p style="margin-top:12px">${line}${vsLast}</p><p class="small muted">"Strength" combines weight and reps, so 100 lb × 12 counts as stronger than 100 lb × 8.</p>`;
  }

  function renderHistory(ul, rows, m, refresh) {
    const show = (n) => {
      ul.innerHTML = rows.slice(0, n).map((e) => `
        <li data-row="${e.id}"><div class="item"><span><div><span class="swatch" style="background:${personColor(e.user_id)}"></span>${esc(personName(e.user_id))}</div>
        <div class="sub">${fmtW(m, e.weight_lbs)} × ${e.reps} reps, ${e.sets} sets</div></span>
        <span class="sub right">${fmtDay(e.performed_on)}${e.user_id === state.user.id ? `<br><button class="edit-link" data-edit="${e.id}">Edit</button><button class="danger-link" data-del="${e.id}" aria-label="Delete">Delete</button>` : ""}</span></div></li>`).join("")
        + (rows.length > n ? `<li><button class="link" id="more">Show more</button></li>` : "")
        + (rows.length ? "" : `<li><p class="muted">Nothing logged yet.</p></li>`);
      const more = ul.querySelector("#more"); if (more) more.onclick = () => show(n + 20);
      ul.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
        if (!window.confirm("Delete this entry?")) return;
        const { error } = await sb.from("entries").delete().eq("id", b.dataset.del);
        if (error) return fail(error, "delete");
        toast("Deleted"); refresh();
      });
      ul.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => editEntry(b.closest("li"), rows.find((e) => e.id === b.dataset.edit), m, refresh));
    };
    show(10);
  }

  // Swap one history row for a small form to fix a typo in weight, sets, reps or date.
  function editEntry(li, e, m, refresh) {
    if (!li || !e) return;
    li.innerHTML = `<form class="edit-form">
      <label for="ew">${isDumbbell(m) ? "Weight of one dumbbell (lb)" : "Weight (lb)"}</label>
      <input id="ew" class="big" inputmode="decimal" required value="${Number(e.weight_lbs)}">
      <div class="row">
        <div><label for="es">Sets</label><select id="es" class="big">${numOpts(1, 10, e.sets)}</select></div>
        <div><label for="er">Reps</label><select id="er" class="big">${numOpts(1, 30, e.reps)}</select></div>
      </div>
      <label for="ed">Date</label><input id="ed" type="date" value="${e.performed_on}" max="${todayStr()}">
      <p class="err" id="eerr"></p>
      <div class="row"><button type="button" class="secondary" id="ecancel">Cancel</button><button id="esave">Save changes</button></div>
    </form>`;
    const f = li.querySelector("form"), q = (s) => li.querySelector(s);
    q("#ew").focus();
    q("#ecancel").onclick = () => refresh();
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const weight = parseFloat(q("#ew").value), sets = parseInt(q("#es").value, 10), reps = parseInt(q("#er").value, 10);
      if (!(weight >= 0 && weight <= 2000) || !(sets >= 1 && sets <= 20) || !(reps >= 1 && reps <= 100)) { q("#eerr").textContent = "Check the numbers: weight, sets (1–20) and reps (1–100)."; return; }
      blurInput(); q("#esave").disabled = true;
      const { error } = await sb.from("entries").update({ weight_lbs: weight, sets, reps, performed_on: q("#ed").value || e.performed_on }).eq("id", e.id);
      if (error) { q("#esave").disabled = false; return fail(error, "edit"); }
      toast("Updated ✓"); refresh();
    };
  }

  // ---------- chart (plain SVG, one line per person) ----------
  function renderChart(host, sess) {
    if (!sess.length) { host.innerHTML = `<p class="muted">The chart appears after the first workout.</p>`; return; }
    const people = [...new Set(sess.map((e) => e.user_id))].sort((a, b) => personIndex(a) - personIndex(b));
    const hidden = new Set();
    let W = 600; const H = 240, L = 40, R = 12, T = 16, B = 28;
    const tip = document.createElement("div"); tip.className = "tip";

    const draw = () => {
      W = Math.max(280, Math.round(host.clientWidth || 600)); // draw at real pixel size so text stays readable
      const shown = sess.filter((e) => !hidden.has(e.user_id));
      const days = sess.map((e) => parseDay(e.performed_on).getTime());
      let x0 = Math.min(...days), x1 = Math.max(...days);
      if (x0 === x1) { x0 -= 3 * 86400000; x1 += 3 * 86400000; }
      const ws = (shown.length ? shown : sess).map((e) => Number(e.weight_lbs));
      let y0 = Math.min(...ws), y1 = Math.max(...ws);
      const padY = Math.max(5, (y1 - y0) * 0.15); y0 = Math.max(0, y0 - padY); y1 = y1 + padY;
      const step = niceStep((y1 - y0) / 4); y0 = Math.floor(y0 / step) * step; y1 = Math.ceil(y1 / step) * step;
      const X = (t) => L + ((t - x0) / (x1 - x0)) * (W - L - R);
      const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);

      let g = "";
      for (let v = y0; v <= y1 + 1e-9; v += step) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`;
      const ticks = 4;
      for (let i = 0; i <= ticks; i++) {
        const t = x0 + ((x1 - x0) * i) / ticks; const d = new Date(t);
        const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        g += `<text class="axis" x="${X(t)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === ticks ? "end" : "middle"}">${fmtDay(s)}</text>`;
      }
      let lines = "", dots = "", labels = "";
      for (const id of people) {
        if (hidden.has(id)) continue;
        const pts = shown.filter((e) => e.user_id === id).map((e) => [X(parseDay(e.performed_on).getTime()), Y(Number(e.weight_lbs)), e]);
        const c = personColor(id);
        if (pts.length > 1) lines += `<polyline class="series" style="stroke:${c}" points="${pts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ")}"/>`;
        dots += pts.map((p) => `<circle class="dot" cx="${p[0]}" cy="${p[1]}" r="4.5" style="fill:${c}"/>`).join("");
        if (people.length <= 4 && pts.length) { const lp = pts[pts.length - 1]; labels += `<text class="dlabel" x="${Math.min(lp[0], W - R - 2)}" y="${lp[1] - 9}" text-anchor="end">${esc(personName(id))}</text>`; }
      }
      host.innerHTML = `
        ${people.length > 1 ? `<div class="legend">${people.map((id) => `<button type="button" data-p="${id}" class="${hidden.has(id) ? "off" : ""}"><span class="swatch" style="background:${personColor(id)}"></span>${esc(personName(id))}</button>`).join("")}</div>` : ""}
        <div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight over time by person">
          ${g}${lines}<line class="cross" id="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" style="display:none"/>${dots}${labels}
          <rect id="hit" x="0" y="0" width="${W}" height="${H}" fill="transparent"/></svg></div>`;
      host.querySelector(".chart").appendChild(tip);
      host.querySelectorAll("[data-p]").forEach((b) => b.onclick = () => {
        const id = b.dataset.p;
        if (hidden.has(id)) hidden.delete(id); else if (hidden.size < people.length - 1) hidden.add(id);
        draw();
      });

      // Hover / tap: snap to the nearest visit date and list everyone's lift that day.
      const svg = host.querySelector("svg"), cross = host.querySelector("#cross");
      const dates = [...new Set(shown.map((e) => e.performed_on))];
      const move = (ev) => {
        const r = svg.getBoundingClientRect();
        const px = ((ev.clientX - r.left) / r.width) * W;
        let best = null, bd = Infinity;
        for (const d of dates) { const dx = Math.abs(X(parseDay(d).getTime()) - px); if (dx < bd) { bd = dx; best = d; } }
        if (!best) return;
        const cx = X(parseDay(best).getTime());
        cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.style.display = "";
        const rows = shown.filter((e) => e.performed_on === best).sort((a, b) => personIndex(a.user_id) - personIndex(b.user_id));
        tip.innerHTML = `<b>${fmtDay(best, true)}</b>` + rows.map((e) => `<div><span class="swatch" style="background:${personColor(e.user_id)}"></span>${esc(personName(e.user_id))}: ${fmtLb(e.weight_lbs)} × ${e.reps}</div>`).join("");
        tip.style.display = "block";
        const left = (cx / W) * r.width; const tw = tip.offsetWidth;
        tip.style.left = `${Math.min(Math.max(0, left + 12 + tw > r.width ? left - tw - 12 : left + 12), r.width - tw)}px`;
        tip.style.top = "8px";
      };
      const leave = (ev) => { if (ev.pointerType !== "mouse") return; tip.style.display = "none"; cross.style.display = "none"; }; // on a phone, keep it open after the finger lifts
      svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move); svg.addEventListener("pointerleave", leave);
    };
    draw();
  }
  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-6))));
    const n = raw / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  // ---------- stats (trends and charts) ----------
  const DAY = 86400000;
  const weekStart = (s) => { const d = parseDay(s); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return d.getTime(); }; // Monday
  const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const fmtBig = (n) => (n >= 10000 ? `${Math.round(n / 1000).toLocaleString("en-CA")}k` : Math.round(n).toLocaleString("en-CA"));
  const volume = (e) => Number(e.weight_lbs) * e.sets * e.reps;

  // Strength index per week: average, across the person's machines, of (latest strength ÷ first strength) × 100.
  // 100 = where they started; 110 = 10% stronger.
  function strengthIndex(sess, userId) {
    const mine = sess.filter((e) => e.user_id === userId);
    if (!mine.length) return [];
    const base = new Map(), cur = new Map();
    const first = weekStart(mine[0].performed_on), last = weekStart(todayStr());
    const pts = []; let i = 0;
    for (let w = first; w <= last; w += 7 * DAY) {
      while (i < mine.length && weekStart(mine[i].performed_on) <= w) {
        const e = mine[i++];
        if (!base.has(e.machine_id)) base.set(e.machine_id, strength(e));
        cur.set(e.machine_id, strength(e));
      }
      const vals = [...cur.keys()].filter((k) => base.get(k) > 0).map((k) => (cur.get(k) / base.get(k)) * 100);
      if (vals.length) pts.push({ x: w, y: vals.reduce((a, b) => a + b, 0) / vals.length });
    }
    return pts;
  }

  function weeklyTotals(raw, weeks, fn) {
    const end = weekStart(todayStr()); const start = end - (weeks - 1) * 7 * DAY;
    const out = []; for (let w = start; w <= end; w += 7 * DAY) out.push({ x: w, y: 0, set: new Set() });
    for (const e of raw) { const w = weekStart(e.performed_on); if (w < start) continue; const b = out[Math.round((w - start) / (7 * DAY))]; if (b) fn(b, e); }
    return out;
  }

  function weekStreak(days) { // consecutive weeks (ending this or last week) with at least one visit
    const weeks = new Set([...days].map(weekStart));
    let w = weekStart(todayStr()); if (!weeks.has(w)) w -= 7 * DAY;
    let n = 0; while (weeks.has(w)) { n++; w -= 7 * DAY; }
    return n;
  }

  function records(raw, userId) { // each time a new best was set on a machine
    const best = new Map(), out = [];
    for (const e of raw.filter((x) => x.user_id === userId)) {
      const s = strength(e), b = best.get(e.machine_id);
      if (b == null || s > b) { if (b != null) out.push({ e, gain: pct(b, s) }); best.set(e.machine_id, s); }
    }
    return out.reverse();
  }

  // Generic line chart: series = [{ id, name, color, pts:[{x,y}] }]
  function lineChart(host, series, opts = {}) {
    series = series.filter((s) => s.pts.length);
    if (!series.length) { host.innerHTML = `<p class="muted">${opts.empty || "Not enough data yet."}</p>`; return; }
    const W = Math.max(280, Math.round(host.clientWidth || 600)), H = opts.height || 220, L = 40, R = 12, T = 16, B = 28;
    const xs = series.flatMap((s) => s.pts.map((p) => p.x)), ys = series.flatMap((s) => s.pts.map((p) => p.y));
    let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x0 === x1) { x0 -= 7 * DAY; x1 += 7 * DAY; }
    let y0 = Math.min(...ys, opts.baseline ?? Infinity), y1 = Math.max(...ys, opts.baseline ?? -Infinity);
    const pad = Math.max(opts.minPad || 2, (y1 - y0) * 0.15); y0 -= pad; y1 += pad;
    const step = niceStep((y1 - y0) / 4); y0 = Math.floor(y0 / step) * step; y1 = Math.ceil(y1 / step) * step;
    const X = (t) => L + ((t - x0) / (x1 - x0)) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
    let g = "";
    for (let v = y0; v <= y1 + 1e-9; v += step) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${(opts.yTick || Math.round)(v)}</text>`;
    if (opts.baseline != null) g += `<line class="base" x1="${L}" x2="${W - R}" y1="${Y(opts.baseline)}" y2="${Y(opts.baseline)}"/>`;
    for (let i = 0; i <= 3; i++) { const t = x0 + ((x1 - x0) * i) / 3; g += `<text class="axis" x="${X(t)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === 3 ? "end" : "middle"}">${fmtDay(ymd(t))}</text>`; }
    let marks = ""; const labels = [];
    for (const s of series) {
      if (s.pts.length > 1) marks += `<polyline class="series" style="stroke:${s.color}" points="${s.pts.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(" ")}"/>`;
      const lp = s.pts[s.pts.length - 1];
      marks += `<circle class="dot" cx="${X(lp.x)}" cy="${Y(lp.y)}" r="4.5" style="fill:${s.color}"/>`;
      if (series.length > 1 && series.length <= 4) labels.push({ x: X(lp.x) - 9, y: Y(lp.y) + 4, name: s.name });
    }
    // Stack end labels to the left of the last points, nudged apart so they never overlap.
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 14) labels[i].y = labels[i - 1].y + 14;
    for (const l of labels) marks += `<text class="dlabel halo" x="${l.x}" y="${l.y}" text-anchor="end">${esc(l.name)}</text>`;
    host.innerHTML = `${series.length > 1 ? `<div class="legend">${series.map((s) => `<span><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}</span>`).join("")}</div>` : ""}
      <div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label || "Chart")}">${g}${marks}
      <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" style="display:none"/><rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/></svg><div class="tip"></div></div>`;
    const svg = host.querySelector("svg"), cross = host.querySelector(".cross"), tip = host.querySelector(".tip");
    const allX = [...new Set(xs)].sort((a, b) => a - b);
    const move = (ev) => {
      const r = svg.getBoundingClientRect(); const px = ((ev.clientX - r.left) / r.width) * W;
      let bx = allX[0]; for (const x of allX) if (Math.abs(X(x) - px) < Math.abs(X(bx) - px)) bx = x;
      cross.setAttribute("x1", X(bx)); cross.setAttribute("x2", X(bx)); cross.style.display = "";
      const rows = series.map((s) => { const p = s.pts.find((q) => q.x === bx); return p ? `<div><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}: ${(opts.yFmt || String)(p.y)}</div>` : ""; }).join("");
      tip.innerHTML = `<b>${opts.weekly ? "Week of " : ""}${fmtDay(ymd(bx), true)}</b>${rows || '<div class="muted">No data</div>'}`;
      tip.style.display = "block";
      const left = (X(bx) / W) * r.width, tw = tip.offsetWidth;
      tip.style.left = `${Math.min(Math.max(0, left + 12 + tw > r.width ? left - tw - 12 : left + 12), r.width - tw)}px`; tip.style.top = "8px";
    };
    svg.addEventListener("pointermove", move); svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") { tip.style.display = "none"; cross.style.display = "none"; } });
  }

  // Generic bar chart: bars = [{ x(label time), y, color?, tip }]
  function barChart(host, bars, opts = {}) {
    if (!bars.some((b) => b.y > 0)) { host.innerHTML = `<p class="muted">${opts.empty || "Nothing logged in this period yet."}</p>`; return; }
    const W = Math.max(280, Math.round(host.clientWidth || 600)), H = opts.height || 180, L = 40, R = 8, T = 14, B = 26;
    const max = Math.max(...bars.map((b) => b.y)); const step = opts.int ? Math.max(1, Math.ceil(niceStep(max / 3))) : niceStep(max / 3); const top = Math.ceil(max / step) * step || 1;
    const Y = (v) => T + (1 - v / top) * (H - T - B); const slot = (W - L - R) / bars.length; const bw = Math.max(4, Math.min(28, slot - 4));
    let g = "";
    for (let v = 0; v <= top + 1e-9; v += step) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${(opts.yTick || fmtBig)(v)}</text>`;
    const every = Math.ceil(bars.length / 4);
    let marks = "";
    bars.forEach((b, i) => {
      const cx = L + slot * i + slot / 2, h = Math.max(0, Y(0) - Y(b.y));
      if (b.y > 0) { const r = Math.min(4, bw / 2, h); const x = cx - bw / 2, y = Y(b.y), y0 = Y(0);
        marks += `<path d="M${x},${y0} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${y0} Z" style="fill:${b.color || "var(--s1)"}"/>`; }
      if ((bars.length - 1 - i) % every === 0) marks += `<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${fmtDay(ymd(b.x))}</text>`;
      marks += `<rect data-i="${i}" x="${L + slot * i}" y="0" width="${slot}" height="${H}" fill="transparent"/>`;
    });
    host.innerHTML = `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label || "Bar chart")}">${g}${marks}</svg><div class="tip"></div></div>`;
    const svg = host.querySelector("svg"), tip = host.querySelector(".tip");
    const show = (ev) => {
      const t = ev.target.closest("[data-i]"); if (!t) return; const b = bars[+t.dataset.i];
      tip.innerHTML = `<b>Week of ${fmtDay(ymd(b.x), true)}</b>${b.tip}`; tip.style.display = "block";
      const r = svg.getBoundingClientRect(); const left = ((L + slot * +t.dataset.i + slot / 2) / W) * r.width; const tw = tip.offsetWidth;
      tip.style.left = `${Math.min(Math.max(0, left - tw / 2), r.width - tw)}px`; tip.style.top = "4px";
    };
    svg.addEventListener("pointermove", show); svg.addEventListener("pointerdown", show);
    svg.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") tip.style.display = "none"; });
  }

  async function viewStats(tabName) {
    const tabs = [["me", "My progress"], ["group", "Group"]];
    const cur = tabName === "group" ? "group" : "me";
    app.innerHTML = `<h1>Stats</h1>
      <div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${k === cur ? "on" : ""}">${l}</button>`).join("")}</div>
      <div id="body"><p class="muted center pad">Loading…</p></div>`;
    app.querySelectorAll("[data-tab]").forEach((b) => b.onclick = () => go(`#/stats/${b.dataset.tab}`));
    const raw = await fetchEntries();
    const sess = sessions(raw);
    if (cur === "me") statsMe($("#body"), raw, sess); else statsGroup($("#body"), raw, sess);
  }

  function statsMe(body, raw, sess) {
    const me = state.user.id;
    const myRaw = raw.filter((e) => e.user_id === me);
    if (!myRaw.length) { body.innerHTML = `<div class="card"><p>Log your first workout and your charts will appear here.</p></div>`; return; }
    const idx = strengthIndex(sess, me);
    const nowIdx = idx.length ? idx[idx.length - 1].y : 100;
    const monthAgo = idx.filter((p) => p.x <= Date.now() - 28 * DAY).pop();
    const days = new Set(myRaw.map((e) => e.performed_on));
    const streak = weekStreak(days);
    const visits = weeklyTotals(myRaw, 12, (b, e) => { b.set.add(e.performed_on); b.y = b.set.size; });
    const vol = weeklyTotals(myRaw, 12, (b, e) => { b.y += volume(e); });
    const thisMonth = myRaw.filter((e) => daysAgo(e.performed_on) < 30).reduce((a, e) => a + volume(e), 0);
    const prs = records(myRaw, me);
    const s = summarize(sess, me);
    const machinesSorted = s.rows.filter((r) => r.p.change != null).sort((a, b) => b.p.change - a.p.change);

    body.innerHTML = `
      <div class="stats">
        <div class="stat"><div class="v ${nowIdx > 100.5 ? "up" : nowIdx < 99.5 ? "down" : ""}">${fmtPct(nowIdx - 100)}</div><div class="k">Stronger than when you started</div></div>
        <div class="stat"><div class="v">${streak} wk${streak === 1 ? "" : "s"}</div><div class="k">Streak (weeks in a row)</div></div>
        <div class="stat"><div class="v">${s.last30}</div><div class="k">Gym days, last 30</div></div>
        <div class="stat"><div class="v">${fmtBig(thisMonth)} lb</div><div class="k">Lifted in the last 30 days</div></div>
      </div>
      <div class="card"><h2 style="margin-top:0">Strength trend</h2>
        <p class="small muted">100 is where you started. Above 100 means stronger.${monthAgo ? ` Last 4 weeks: <b class="${nowIdx - monthAgo.y > 0.5 ? "up" : nowIdx - monthAgo.y < -0.5 ? "down" : ""}">${fmtPct(nowIdx - monthAgo.y)}</b>.` : ""}</p>
        <div id="c-idx"></div></div>
      <div class="card"><h2 style="margin-top:0">Gym days per week</h2><p class="small muted">Last 12 weeks</p><div id="c-visits"></div></div>
      <div class="card"><h2 style="margin-top:0">Pounds lifted per week</h2><p class="small muted">Weight × sets × reps, all machines added up</p><div id="c-vol"></div></div>
      ${machinesSorted.length ? `<div class="card"><h2 style="margin-top:0">Machine by machine</h2><p class="small muted">Strength change since your first visit</p><div id="c-mach"></div></div>` : ""}
      <div class="card" style="padding:4px 14px 10px"><h2>🏆 Personal records</h2>
        ${prs.length ? `<ul class="list">${prs.slice(0, 8).map((r) => `<li><a href="#/m/${r.e.machine_id}"><span><div>${esc((machineById(r.e.machine_id) || {}).name || "")}</div>
          <div class="sub">${fmtLb(r.e.weight_lbs)} × ${r.e.reps} · ${fmtDay(r.e.performed_on)}</div></span><span class="pill up">▲ ${fmtPct1(r.gain)}</span></a></li>`).join("")}</ul>`
          : `<p class="muted">Beat a previous visit on any machine to set your first record.</p>`}</div>`;

    lineChart($("#c-idx"), [{ id: me, name: state.me.display_name, color: personColor(me), pts: idx }], { baseline: 100, weekly: true, label: "Strength trend", yFmt: (v) => `${Math.round(v)} (${fmtPct(v - 100)})`, empty: "Log a second visit on a machine to see your trend." });
    barChart($("#c-visits"), visits.map((b) => ({ x: b.x, y: b.y, color: personColor(me), tip: `${b.y} gym day${b.y === 1 ? "" : "s"}` })), { int: true, yTick: (v) => Math.round(v), label: "Gym days per week" });
    barChart($("#c-vol"), vol.map((b) => ({ x: b.x, y: b.y, color: personColor(me), tip: `${fmtBig(b.y)} lb lifted` })), { label: "Pounds lifted per week" });
    if (machinesSorted.length) hbars($("#c-mach"), machinesSorted.map((r) => ({ label: r.m.name, value: r.p.change, href: `#/m/${r.m.id}` })));
  }

  function statsGroup(body, raw, sess) {
    const people = state.profiles.filter((p) => raw.some((e) => e.user_id === p.id));
    if (!people.length) { body.innerHTML = `<div class="card"><p>Nobody has logged a workout yet.</p></div>`; return; }
    const rows = people.map((p) => {
      const idx = strengthIndex(sess, p.id); const mine = raw.filter((e) => e.user_id === p.id);
      return { p, idx, now: idx.length ? idx[idx.length - 1].y - 100 : 0,
        days30: new Set(mine.filter((e) => daysAgo(e.performed_on) < 30).map((e) => e.performed_on)).size,
        vol30: mine.filter((e) => daysAgo(e.performed_on) < 30).reduce((a, e) => a + volume(e), 0),
        streak: weekStreak(new Set(mine.map((e) => e.performed_on))) };
    });
    const board = (key, fmt, title, emoji) => {
      const sorted = [...rows].sort((a, b) => b[key] - a[key]);
      return `<div class="card" style="padding:4px 14px 10px"><h2>${emoji} ${title}</h2><ol class="list rank">${sorted.map((r, i) => `
        <li><a href="#/p/${r.p.id}"><span>${["🥇", "🥈", "🥉"][i] || `<span class="rank-n">${i + 1}</span>`} <span class="swatch" style="background:${personColor(r.p.id)}"></span>${esc(r.p.display_name)}</span><b>${fmt(r[key])}</b></a></li>`).join("")}</ol></div>`;
    };
    const groupVol = weeklyTotals(raw, 12, (b, e) => { b.y += volume(e); });
    const groupDays = weeklyTotals(raw, 12, (b, e) => { b.set.add(e.user_id + e.performed_on); b.y = b.set.size; });
    const totalDays = rows.reduce((a, r) => a + r.days30, 0), totalVol = rows.reduce((a, r) => a + r.vol30, 0);
    const avgGain = rows.reduce((a, r) => a + r.now, 0) / rows.length;

    body.innerHTML = `
      <div class="stats">
        <div class="stat"><div class="v ${avgGain > 0.5 ? "up" : avgGain < -0.5 ? "down" : ""}">${fmtPct(avgGain)}</div><div class="k">Group average strength gain</div></div>
        <div class="stat"><div class="v">${totalDays}</div><div class="k">Gym days together, last 30</div></div>
        <div class="stat"><div class="v">${fmtBig(totalVol)} lb</div><div class="k">Lifted by the group, last 30 days</div></div>
      </div>
      <div class="card"><h2 style="margin-top:0">Who's getting stronger</h2><p class="small muted">Each person's strength compared with their own start (100). Fair for everyone, whatever weight they lift.</p><div id="c-idx"></div></div>
      ${board("now", fmtPct, "Biggest strength gain", "💪")}
      ${board("days30", (v) => `${v} day${v === 1 ? "" : "s"}`, "Most gym days (last 30)", "📅")}
      ${board("streak", (v) => `${v} wk${v === 1 ? "" : "s"}`, "Longest current streak", "🔥")}
      <div class="card"><h2 style="margin-top:0">Group gym days per week</h2><p class="small muted">Last 12 weeks, everyone added up</p><div id="c-days"></div></div>
      <div class="card"><h2 style="margin-top:0">Pounds lifted by the group</h2><p class="small muted">Per week, everyone added up</p><div id="c-vol"></div></div>`;

    lineChart($("#c-idx"), rows.map((r) => ({ id: r.p.id, name: r.p.display_name, color: personColor(r.p.id), pts: r.idx })), { baseline: 100, weekly: true, label: "Strength trend by person", yFmt: (v) => `${fmtPct(v - 100)}` });
    barChart($("#c-days"), groupDays.map((b) => ({ x: b.x, y: b.y, color: "var(--s1)", tip: `${b.y} gym day${b.y === 1 ? "" : "s"} in total` })), { int: true, yTick: (v) => Math.round(v), label: "Group gym days per week" });
    barChart($("#c-vol"), groupVol.map((b) => ({ x: b.x, y: b.y, color: "var(--s1)", tip: `${fmtBig(b.y)} lb lifted` })), { label: "Group pounds lifted per week" });
  }

  // Horizontal bars for percent change, centred on 0 (green right = stronger, red left = weaker).
  function hbars(host, items) {
    const max = Math.max(5, ...items.map((i) => Math.abs(i.value)));
    host.innerHTML = `<ul class="hbars">${items.map((i) => {
      const w = (Math.abs(i.value) / max) * 50;
      return `<li><a href="${i.href}"><span class="hb-label">${esc(i.label)}</span>
        <span class="hb-track"><span class="hb-zero"></span><span class="hb-bar ${i.value >= 0 ? "pos" : "neg"}" style="${i.value >= 0 ? `left:50%` : `right:50%`};width:${w}%"></span></span>
        <span class="hb-val ${i.value > 0.5 ? "up" : i.value < -0.5 ? "down" : ""}">${fmtPct(i.value)}</span></a></li>`;
    }).join("")}</ul>`;
  }

  // ---------- group ----------
  function summarize(sess, userId) {
    const mine = sess.filter((e) => e.user_id === userId);
    const byM = new Map();
    for (const e of mine) { if (!byM.has(e.machine_id)) byM.set(e.machine_id, []); byM.get(e.machine_id).push(e); }
    const rows = [...byM.entries()].map(([mid, list]) => ({ m: machineById(mid), p: progressOf(list) })).filter((r) => r.m);
    const comparable = rows.filter((r) => r.p.change != null);
    const improving = comparable.filter((r) => r.p.change > 0.5).length;
    const avg = comparable.length ? comparable.reduce((a, r) => a + r.p.change, 0) / comparable.length : null;
    const visitDays = new Set(mine.map((e) => e.performed_on));
    const last30 = [...visitDays].filter((d) => daysAgo(d) < 30).length;
    const lastDay = mine.length ? mine[mine.length - 1].performed_on : null;
    return { rows, comparable, improving, avg, last30, lastDay };
  }

  async function viewPeople() {
    app.innerHTML = `<h1>The group</h1><div id="list"><p class="muted center pad">Loading…</p></div>`;
    const sess = sessions(await fetchEntries());
    const cards = state.profiles.map((p) => ({ p, s: summarize(sess, p.id) }))
      .sort((a, b) => (b.s.avg ?? -1e9) - (a.s.avg ?? -1e9));
    $("#list").innerHTML = cards.map(({ p, s }) => `
      <a class="card" href="#/p/${p.id}" style="display:block;text-decoration:none">
        <div class="spread"><b><span class="swatch" style="background:${personColor(p.id)}"></span>${esc(p.display_name)}${p.id === state.user.id ? " (you)" : ""}</b>
          ${s.avg == null ? `<span class="pill">getting started</span>` : trendBadge(s.avg)}</div>
        <p class="small muted">${s.comparable.length ? `Stronger on ${s.improving} of ${s.comparable.length} machine${s.comparable.length === 1 ? "" : "s"}` : `${s.rows.length} machine${s.rows.length === 1 ? "" : "s"} logged`}
          · ${s.last30} gym day${s.last30 === 1 ? "" : "s"} in the last 30 · ${s.lastDay ? "last went " + relDay(s.lastDay) : "no workouts yet"}</p>
      </a>`).join("") + `<p class="small muted">Percent is the average strength change since each person started, across their machines.</p>`;
  }

  async function viewPerson(id) {
    const person = state.profiles.find((p) => p.id === id);
    if (!person) return go("#/people");
    app.innerHTML = `<h1><span class="swatch" style="background:${personColor(id)};width:14px;height:14px"></span>${esc(person.display_name)}</h1><div id="list"><p class="muted center pad">Loading…</p></div>`;
    const sess = sessions(await fetchEntries((q) => q.eq("user_id", id)));
    const s = summarize(sess, id);
    $("#list").innerHTML = `
      <div class="stats" style="margin:10px 0">
        <div class="stat"><div class="v ${s.avg > 0.5 ? "up" : s.avg < -0.5 ? "down" : ""}">${s.avg == null ? "–" : fmtPct(s.avg)}</div><div class="k">Average strength change</div></div>
        <div class="stat"><div class="v">${s.last30}</div><div class="k">Gym days, last 30</div></div>
        <div class="stat"><div class="v">${s.rows.length}</div><div class="k">Machines</div></div>
      </div>
      ${s.rows.length ? `<div class="card" style="padding:4px 14px"><ul class="list">${s.rows.sort((a, b) => b.p.last.performed_on.localeCompare(a.p.last.performed_on)).map((r) => `
        <li><a href="#/m/${r.m.id}"><span class="withthumb">${thumb(r.m)}<span><div>${esc(r.m.name)}</div>
        <div class="sub">${fmtLb(r.p.first.weight_lbs)} → ${fmtW(r.m, r.p.last.weight_lbs)} · ${r.p.visits} visit${r.p.visits === 1 ? "" : "s"}</div></span>
        <span class="chev">${trendBadge(r.p.change)}</span></a></li>`).join("")}</ul></div>` : `<div class="card"><p class="muted">No workouts logged yet.</p></div>`}`;
  }

  // ---------- me ----------
  function viewMe() {
    const standalone = window.navigator.standalone || window.matchMedia("(display-mode: standalone)").matches;
    app.innerHTML = `
      <h1>Me</h1>
      <form id="f" class="card"><label for="name">Name friends see</label><input id="name" maxlength="40" required value="${esc(state.me.display_name)}">
        <button>Save name</button></form>
      ${state.gymsReady ? `<div class="card"><label for="gym" style="margin-top:0">Gym I'm at</label>${gymSelect("gym")}
        ${myGym() ? `<p><button class="link" id="rengym">Rename this gym</button></p>` : ""}
        <p class="small muted">Sticker numbers differ at each GoodLife club, so machines are kept per gym. Your progress and stats count every gym.</p></div>` : ""}
      ${standalone ? "" : `<div class="card"><h2 style="margin-top:0">Put the app on your home screen</h2>
        <ol style="padding-left:20px;margin:0"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (square with an arrow).</li>
        <li>Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol></div>`}
      <div class="card"><p class="small muted">Signed in as ${esc(state.user.email)}</p><button class="secondary" id="out">Sign out</button></div>`;
    $("#f").onsubmit = async (ev) => {
      ev.preventDefault();
      const { error } = await sb.from("profiles").update({ display_name: $("#name").value.trim() }).eq("id", state.user.id);
      if (error) return fail(error, "name");
      await loadShared(); toast("Saved ✓");
    };
    $("#out").onclick = async () => { await sb.auth.signOut(); };
    if (state.gymsReady) wireGymSelect("gym", () => route());
    const rg = $("#rengym");
    if (rg) rg.onclick = async () => {
      const g = myGym(); const name = (window.prompt("Name of this GoodLife location", g.name) || "").trim().slice(0, 80);
      if (!name || name === g.name) return;
      const { error } = await sb.from("gyms").update({ name }).eq("id", g.id);
      if (error) return fail(error, "rename gym");
      await loadShared(); toast("Gym renamed ✓"); route();
    };
  }

  // ---------- start ----------
  let booted = false;
  sb.auth.onAuthStateChange(async (event, session) => {
    if (event === "PASSWORD_RECOVERY") state.recovery = true;
    const newUser = session ? session.user : null;
    const changed = (newUser && newUser.id) !== (state.user && state.user.id);
    state.user = newUser;
    if (event === "TOKEN_REFRESHED" || (booted && !changed && event !== "PASSWORD_RECOVERY")) return;
    booted = true;
    // Defer so we don't call Supabase from inside its own auth callback.
    setTimeout(async () => {
      if (state.user) {
        try {
          await loadShared();
          // New accounts: create the profile from the name typed at sign-up.
          const name = ((state.user.user_metadata || {}).display_name || "").trim();
          if (!state.me && name) {
            const { error } = await sb.from("profiles").upsert({ id: state.user.id, display_name: name.slice(0, 40) });
            if (!error) await loadShared();
          }
        } catch (e) { fail(e, "load"); }
      } else { state.me = null; state.profiles = []; state.machines = []; }
      route();
    }, 0);
  });
})();
