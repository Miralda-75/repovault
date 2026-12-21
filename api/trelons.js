// Env var untuk MODE OWNER:
//   SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_USER_ID (diutamakan), ADMIN_EMAIL (cadangan)
//   GITHUB_TOKEN (opsional -> limit pencarian GitHub lebih besar)
// Env var untuk PEMBATAS PEMAKAIAN (rate limit):
//   SUPABASE_URL + SUPABASE_SERVICE_KEY (rahasia, HANYA di Vercel, jangan di js/config.js)
// Env var untuk KEAMANAN ORIGIN:
//   ALLOWED_ORIGINS (daftar domain dipisah koma, contoh: https://repovault.vercel.app)

export const config = { maxDuration: 30 };

// Daftar model aktif tier gratis Groq (bisa dipaksa lewat GROQ_MODEL)
const MODELS = [...new Set([
  process.env.GROQ_MODEL,
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b"
].filter(Boolean))];

// Budget token & batas input mutlak
const MAX_INPUT_TOKENS = 3000;
const MAX_CANDIDATES = 12;
const MAX_MSG_ABSOLUTE = 1000;
const MAX_REPOS_CONTEXT = 2000;
const MAX_HISTORY_ITEMS = 10;

// Batas global harian (melindungi kuota gratis dari serangan terdistribusi)
const GLOBAL_DAILY_LIMITS = {
  guest: { max: 1000, windowSec: 86400 },
  user: { max: 3000, windowSec: 86400 }
};

// Pembatas cadangan di memori bila RPC Supabase gagal (maks 3 req/menit per IP untuk tamu)
const FALLBACK_GUEST_MAX_PER_MIN = 3;
const fallbackBuckets = new Map();

// Origin default bila ALLOWED_ORIGINS belum diisi di Vercel (ganti ke domain produksimu)
const DEFAULT_ALLOWED_ORIGINS = ["https://repovault-555.vercel.app", "https://repovault.vercel.app"];

const estTokens = (s) => Math.ceil(String(s || "").length / 3);
const stripThink = (s) => String(s || "").replace(/<think>[\s\S]*?<\/think>/gi, "");

async function callGroq(apiKey, model, messages, useJsonMode, withExtras = true) {
  const body = {
    model,
    messages,
    temperature: 0.4,
    max_tokens: 1000
  };
  if (withExtras && model.startsWith("openai/gpt-oss")) {
    body.reasoning_effort = "low";
    body.include_reasoning = false;
  }
  if (useJsonMode) body.response_format = { type: "json_object" };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  } catch (err) {
    return {
      response: { ok: false, status: 0, headers: new Headers() },
      data: { error: { message: err.name === "AbortError" ? "timeout" : String(err.message || err) } }
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ================= FAILOVER MULUS ================= */

const cooldown = new Map();

function waitFromMessage(msg) {
  const m = /try again in ([\dhms.]+)/i.exec(msg || "");
  if (!m) return null;
  let sec = 0;
  const re = /(\d+(?:\.\d+)?)(h|ms|m|s)/g;
  let x;
  while ((x = re.exec(m[1]))) {
    const v = parseFloat(x[1]);
    sec += x[2] === "h" ? v * 3600 : x[2] === "m" ? v * 60 : x[2] === "ms" ? v / 1000 : v;
  }
  return sec || null;
}

function modelOrder() {
  const now = Date.now();
  const ready = MODELS.filter((m) => (cooldown.get(m) || 0) <= now);
  if (ready.length) return ready;
  return [...MODELS].sort((a, b) => (cooldown.get(a) || 0) - (cooldown.get(b) || 0)).slice(0, 1);
}

function describeFailure(model, response, data) {
  const status = response?.status || 0;
  const message = String(data?.error?.message || "").replace(/\s+/g, " ").slice(0, 300);
  const msg = message.toLowerCase();
  const ra = parseFloat(response?.headers?.get?.("retry-after"));

  let type = "other";
  let cool = 0;
  if (status === 401) {
    type = "auth";
  } else if (
    status === 404 ||
    data?.error?.code === "model_not_found" ||
    /decommission|does not exist|no longer supported|deprecat/.test(msg)
  ) {
    type = "model_gone"; cool = 1800;
  } else if (status === 403) {
    type = "model_blocked"; cool = 1800;
  } else if (status === 413) {
    type = "too_large"; cool = 10;
  } else if (status === 429) {
    type = "rate_limit";
    const w = Number.isFinite(ra) ? ra : (waitFromMessage(message) ?? 30);
    cool = Math.min(Math.max(Math.ceil(w), 5), 3600);
  } else if (status === 0 || status >= 500) {
    type = "server"; cool = 15;
  }
  if (cool) cooldown.set(model, Date.now() + cool * 1000);
  return { model, status, type, cool, message };
}

async function requestModel(apiKey, model, messages) {
  const variants = [
    { json: true, extras: true },
    { json: false, extras: true },
    { json: false, extras: false }
  ];
  let result;
  let salvage = null;
  for (const v of variants) {
    result = await callGroq(apiKey, model, messages, v.json, v.extras);
    if (result.response.ok || result.response.status !== 400) return result;
    salvage = result.data?.error?.failed_generation || salvage;
  }
  if (salvage) {
    return { response: { ok: true, status: 200 }, data: { choices: [{ message: { content: salvage } }] } };
  }
  return result;
}

/* ================= HEMAT TOKEN ================= */

const STOP = new Set([
  "yang", "dan", "atau", "untuk", "dengan", "dari", "ini", "itu", "ada", "apa", "apakah", "bisa", "tolong",
  "mau", "ingin", "cari", "carikan", "cariin", "berikan", "kasih", "minta", "saya", "aku", "kamu", "dong", "nih", "deh",
  "the", "and", "for", "with", "you", "can", "please", "repo", "repository", "rekomendasi", "rekomendasikan",
  "buat", "di", "ke", "halo", "hai", "hi", "hello"
]);
const ALIAS = {
  komponen: "components", gratis: "free", belajar: "learning", pelajari: "learning",
  alat: "tools", perkakas: "tools", tampilan: "ui", desain: "design",
  pemula: ["beginner", "learning"]
};

const tokenize = (s) =>
  String(s || "").toLowerCase().split(/[^a-z0-9#+.]+/).filter((w) => w.length >= 2 && !STOP.has(w));

const tokHit = (arr, t) =>
  arr.some((w) => w === t || (t.length >= 3 && w.length >= 3 && (w.startsWith(t) || t.startsWith(w))));

function pickCatalog(catalog, queryText, max) {
  const q = new Set();
  tokenize(queryText).forEach((t) => { q.add(t); if (ALIAS[t]) [].concat(ALIAS[t]).forEach((a) => q.add(a)); });

  const scored = catalog
    .map((r) => {
      const name = tokenize(`${r.name} ${r.owner}`);
      const meta = tokenize(`${r.category} ${r.language}`);
      const text = tokenize(`${r.description} ${r.notes}`);
      let s = 0;
      q.forEach((t) => {
        if (tokHit(name, t)) s += 3;
        if (tokHit(meta, t)) s += 2;
        if (tokHit(text, t)) s += 1;
      });
      return { r, s };
    })
    .sort((a, b) => b.s - a.s);

  const matched = scored.filter((x) => x.s > 0);
  const list = matched.length ? matched.slice(0, max) : scored.slice(0, Math.min(6, max));
  return list.map((x) => x.r);
}

const cell = (s, n) => String(s ?? "").replace(/\s+/g, " ").replace(/\|/g, "/").trim().slice(0, n);

function categorySummary(catalog) {
  const counts = {};
  catalog.forEach((r) => { if (r.category) counts[r.category] = (counts[r.category] || 0) + 1; });
  return Object.entries(counts).map(([k, v]) => `${k}(${v})`).join(", ").slice(0, 300);
}

/* ================= PENCARIAN VAULT (disaring di server, bukan oleh LLM) ================= */

const SEARCH_MAX = 10;

// Samakan teks: huruf kecil, buang spasi dan semua tanda (- _ . / dll). "Open Claw" = "open-claw" = "OpenClaw".
const normKey = (s) => String(s ?? "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// Stars disimpan sebagai teks ("78k+", "1.2k+", "950"), ubah ke angka dulu sebelum diurutkan
function parseStars(value) {
  const s = String(value ?? "").toLowerCase().replace(/[,\s+]/g, "");
  const m = s.match(/^(\d+(?:\.\d+)?)([km])?/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  return Math.round(m[2] === "m" ? n * 1e6 : m[2] === "k" ? n * 1e3 : n);
}

// Bintang terbanyak dulu; kalau sama, urut nama biar hasilnya stabil
const byStarsDesc = (a, b) =>
  parseStars(b.stars) - parseStars(a.stars) || String(a.name).localeCompare(String(b.name));

const SEARCH_FILLER = new Set([
  "repo", "repos", "repository", "repositori", "yang", "bernama", "namanya", "nama", "berjudul", "judulnya",
  "dong", "donk", "deh", "nih", "tuh", "ya", "yah", "sih", "lah", "kan", "aja", "saja", "tolong", "please", "pls",
  "plis", "mohon", "coba", "dulu", "di", "dalam", "vault", "brankas", "ini", "itu", "gak", "nggak", "ga", "ada",
  "dengan", "si", "kak", "bang", "min", "bisa", "bisakah", "nya"
]);

// Ambil kandidat (nama repo / nama owner) dari potongan kalimat: buang kata isian & tanda baca di ujung kata
function candidateFrom(text) {
  return String(text || "")
    .split(/\s+/)
    .map((t) => t.replace(/^[^\p{L}\p{N}@]+|[^\p{L}\p{N}]+$/gu, "").replace(/^@/, ""))
    .filter((t) => t && !SEARCH_FILLER.has(t.toLowerCase()))
    .join(" ")
    .trim();
}

const OWNER_STRONG =
  /\b(?:(?:dibuat|dibikin|dibangun|dikembangkan)\s+(?:oleh|sama|ama)|buatan|bikinan|pembuat(?:nya)?|author|created\s+by|made\s+by|built\s+by)\b/i;
const OWNER_WEAK = /\b(?:milik|punya(?:nya)?|karya|owner|by|dari\s+(?:owner|akun|user|developer|dev|github))\b/i;
const OWNER_CUT = /\s+(?:yang|di|dan|dengan|paling|urut|terbanyak|dong|donk|deh|nih|ya|yah|aja|saja)\b/i;

// Cari semua repo milik owner yang namanya cocok. Exact lebih diutamakan; kalau tidak ada baru yang mengandung.
function findByOwner(catalog, cand, exactOnly = false) {
  const key = normKey(cand);
  if (!key) return null;
  const owners = new Map(); // key -> nama asli
  for (const r of catalog) {
    const ok = normKey(r.owner);
    if (ok && !owners.has(ok)) owners.set(ok, r.owner);
  }
  let hit = owners.has(key) ? [key] : [];
  if (!hit.length && !exactOnly && key.length >= 3) {
    hit = [...owners.keys()].filter((ok) => ok.includes(key) || (ok.length >= 3 && key.includes(ok)));
  }
  if (!hit.length) return null;
  const set = new Set(hit);
  const all = catalog.filter((r) => set.has(normKey(r.owner))).sort(byStarsDesc);
  return {
    mode: "owner",
    label: owners.get(hit[0]),
    total: all.length,
    repos: all.slice(0, SEARCH_MAX)
  };
}

// Cari berdasarkan nama repo. Nama yang PERSIS sama (setelah dinormalisasi) ditaruh paling atas.
function findByName(catalog, cand, exactOnly = false) {
  const key = normKey(cand);
  // Kata terlalu pendek ("ai", "ui", "go") dianggap topik, bukan nama repo -> biar ditangani alur LLM lama
  if (!key || key.length < 3) return null;
  const exact = [];
  const partial = [];
  for (const r of catalog) {
    const rk = normKey(r.name);
    if (!rk) continue;
    if (rk === key || normKey(r.owner) + rk === key) exact.push(r);
    else if (!exactOnly && rk.includes(key)) partial.push(r);
  }
  if (!exact.length && !partial.length) return null;
  exact.sort(byStarsDesc);
  partial.sort(byStarsDesc);
  return {
    mode: "name",
    label: cand,
    total: exact.length + partial.length,
    exactCount: exact.length,
    repos: [...exact, ...partial].slice(0, SEARCH_MAX)
  };
}

// Kembalikan null kalau pesan bukan pencarian by owner / by nama / top bintang -> alur lama (LLM) tetap jalan
function detectVaultSearch(catalog, message) {
  const text = String(message || "").trim();
  if (!text || !catalog.length) return null;

  // 1) Berdasarkan pembuat / owner
  const strong = OWNER_STRONG.exec(text);
  const weak = strong ? null : OWNER_WEAK.exec(text);
  const om = strong || weak;
  if (om) {
    let rest = text.slice(om.index + om[0].length).replace(/^\s*(?:nya\b|:|-)?\s*/i, "");
    rest = rest.replace(/^(?:github|akun|user|owner)\b\s*/i, "");
    const cut = OWNER_CUT.exec(rest);
    if (cut) rest = rest.slice(0, cut.index);
    const cand = candidateFrom(rest);
    if (cand) {
      const found = findByOwner(catalog, cand);
      if (found) return found;
      if (strong) return { mode: "owner", label: cand, total: 0, repos: [], notFound: true };
    }
  }

  const tokens = text.split(/\s+/).filter(Boolean);

  // 2) Repo dengan bintang terbanyak / terpopuler (hanya untuk pesan pendek, supaya tidak menyerobot pencarian topik)
  const asksStars = /\b(?:bintang|stars?)\b/i.test(text) && /\b(?:terbanyak|paling\s+banyak|tertinggi|terbesar|teratas|top)\b/i.test(text);
  const asksPopular = /\b(?:terpopuler|populer|popular|terfavorit|favorit)\b/i.test(text) && /\brepo(?:s|sitory|sitori)?\b/i.test(text);
  if (tokens.length <= 6 && (asksStars || asksPopular)) {
    const all = [...catalog].sort(byStarsDesc);
    return { mode: "stars", label: "", total: all.length, repos: all.slice(0, SEARCH_MAX) };
  }

  // 3) Berdasarkan nama repo
  const tm = /\b(?:cari(?:in|kan|kn)?|search|find|temukan|temuin)\b/i.exec(text);
  if (tm) {
    let cand = candidateFrom(text.slice(tm.index + tm[0].length));
    if (!cand) cand = candidateFrom(text.slice(0, tm.index));
    if (cand) {
      const byName = findByName(catalog, cand);
      if (byName) return byName;
      const byOwner = findByOwner(catalog, cand, true); // "cariin microsoft" -> repo milik owner microsoft
      if (byOwner) return byOwner;
    }
    return null;
  }

  // Pesan pendek tanpa kata "cari" tapi persis sama dengan nama repo (mis. "openclaw", "open claw")
  const bare = candidateFrom(text);
  if (bare && bare.split(/\s+/).length <= 4) return findByName(catalog, bare, true);
  return null;
}

function fallbackSearchReply(s) {
  const shown = s.repos.length;
  const trimmed = s.total > shown ? `${shown} teratas dari ${s.total}` : `${shown}`;
  if (s.mode === "owner") {
    if (s.notFound) return `Belum ada repo dari "${s.label}" di RepoVault. Coba cek lagi penulisan nama ownernya.`;
    return `Ketemu ${trimmed} repo dari ${s.label} di vault, diurutkan dari bintang terbanyak.`;
  }
  if (s.mode === "stars") return `Ini ${shown} repo dengan bintang terbanyak di vault.`;
  if (s.exactCount) {
    const rest = s.total - s.exactCount;
    return `Ketemu repo bernama ${s.label} di vault` +
      (rest > 0 ? `, ditambah ${rest > shown - s.exactCount ? "beberapa" : rest} repo dengan nama mirip` : "") +
      `. Urutannya: yang namanya persis sama dulu, lalu bintang terbanyak.`;
  }
  return `Nggak ada yang persis bernama ${s.label}, tapi ada ${trimmed} repo dengan nama mirip, diurutkan dari bintang terbanyak.`;
}

// Hasil sudah ditentukan server. LLM hanya merangkai kalimat pembuka; daftar repo (recommended_ids) tidak ikut dipilih LLM.
async function answerVaultSearch(apiKey, s, userMessage) {
  const ids = s.repos.map((r) => r.id);
  const fallback = { reply: fallbackSearchReply(s), recommended_ids: ids };
  if (s.notFound || s.repos.length === 0) return { ...fallback, recommended_ids: [] };

  const ctx =
    s.mode === "owner"
      ? `Pencarian berdasarkan pembuat/owner "${s.label}": ${s.total} repo ditemukan di vault, ${s.repos.length} ditampilkan, urut bintang terbanyak.`
      : s.mode === "stars"
        ? `Repo dengan bintang terbanyak di vault: ${s.repos.length} teratas dari ${s.total} repo.`
        : `Pencarian berdasarkan nama repo "${s.label}": ${s.total} repo ditemukan, ${s.repos.length} ditampilkan. ` +
          (s.exactCount ? `${s.exactCount} repo namanya persis sama (ditaruh paling atas), sisanya nama mirip, urut bintang terbanyak.` : `Tidak ada yang persis sama, semuanya nama mirip, urut bintang terbanyak.`);

  const systemPrompt = `
Kamu adalah Trelons, AI Assistant resmi RepoVault. Gaya bicara: ramah, santai, ringkas, bahasa Indonesia.
Pencarian SUDAH dilakukan oleh server dan hasilnya final. Daftar repo di bawah akan tampil sebagai kartu (nama, deskripsi, bintang, tombol Lihat Repo) tepat di bawah jawabanmu.
Tugasmu hanya menulis kalimat pembuka singkat (maksimal 3 kalimat) yang menyampaikan hasil pencarian.
ATURAN:
- Jangan menambah, mengarang, atau menyebut repo yang tidak ada di daftar.
- Jangan menulis ulang seluruh daftar; cukup sebut jumlahnya dan, bila perlu, 1-2 nama teratas.
- Teks polos: tanpa tanda bintang, hashtag, atau markdown.
- Balas JSON valid SAJA: {"reply":"..."}

KONTEKS: ${ctx}
HASIL (id|nama|owner|bintang|deskripsi):
${s.repos.map((r) => [r.id, cell(r.name, 60), cell(r.owner, 40), cell(r.stars, 12), cell(r.description, 90)].join("|")).join("\n")}
`;

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `${String(userMessage).slice(0, 300)}\n\n(Balas hanya dengan JSON valid sesuai format di atas.)` }
  ];

  try {
    for (const model of modelOrder().slice(0, 2)) {
      const { response, data } = await requestModel(apiKey, model, messages);
      if (!response.ok) {
        const info = describeFailure(model, response, data);
        if (info.type === "auth") break;
        continue;
      }
      const raw = stripThink(data.choices?.[0]?.message?.content || "");
      let reply = "";
      try {
        const m = raw.match(/\{[\s\S]*\}/);
        reply = String(JSON.parse(m ? m[0] : raw).reply || "");
      } catch {
        reply = "";
      }
      reply = reply.replace(/[*#`]/g, "").trim();
      if (reply) return { reply, recommended_ids: ids };
    }
  } catch {
    console.error("[trelons] susun jawaban pencarian gagal");
  }
  return fallback; // LLM sibuk / limit: hasil pencarian tetap tampil
}

/* ================= KEAMANAN: ORIGIN & INTENT OWNER ================= */

function isOriginAllowed(req) {
  const origin = req.headers?.origin;
  if (!origin) return true; // Request tanpa Origin (misal server/curl) tetap diproses
  const envList = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  const allowed = envList.length ? envList : DEFAULT_ALLOWED_ORIGINS;
  return allowed.includes(String(origin).trim().replace(/\/+$/, ""));
}

// Penjaga niat aksi owner: mencegah prompt injection dari deskripsi repo
function hasOwnerAddIntent(message) {
  return /\b(tambah\w*|add|import\w*|ambil\w*|masukin|masukkan)\b/i.test(String(message || ""));
}

/* ================= MODE OWNER ================= */

const CATEGORIES = ["UI Components", "Free APIs", "Learning Roadmap", "Dev Tools"];
const DEFAULT_CATEGORY = "Dev Tools";
const MAX_ADD = 25;

const trunc = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

// Verifikasi owner lewat ADMIN_USER_ID (UUID), ADMIN_EMAIL hanya cadangan bila UUID belum diisi
async function verifyOwner(token) {
  const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = process.env.SUPABASE_ANON_KEY;
  const adminUserId = (process.env.ADMIN_USER_ID || "").trim();
  const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();

  if (!url || !anon || (!adminUserId && !adminEmail)) {
    return {
      owner: false,
      issue: "Mode owner belum aktif: isi SUPABASE_URL, SUPABASE_ANON_KEY, dan ADMIN_USER_ID di Vercel, lalu redeploy."
    };
  }
  try {
    const r = await fetch(`${url}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anon }
    });
    if (!r.ok) {
      return { owner: false, issue: "Sesi login owner tidak valid. Coba Sign Out lalu Sign In lagi." };
    }
    const user = await r.json();
    const isOwner = adminUserId
      ? String(user.id || "") === adminUserId
      : String(user.email || "").toLowerCase() === adminEmail;
    return {
      owner: isOwner,
      loggedIn: Boolean(user.id),
      userId: user.id || null,
      issue: null
    };
  } catch {
    console.error("[trelons] verifikasi owner gagal");
    return { owner: false, issue: "Gagal memverifikasi sesi owner ke Supabase." };
  }
}

function normalizeAction(a = {}) {
  const num = (v) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  };
  const clean = (v, n = 100) =>
    String(v || "").replace(/[^\p{L}\p{N}\s\-_.+#]/gu, " ").replace(/\s+/g, " ").trim().slice(0, n);

  let count = num(a.count) ?? 10;
  count = Math.min(Math.max(count, 1), MAX_ADD);

  let days = num(a.created_within_days);
  days = days && days > 0 ? Math.min(days, 365) : null;

  let minStars = num(a.min_stars);
  minStars = minStars && minStars > 0 ? minStars : null;

  const keywords = clean(a.keywords);
  const language = clean(a.language, 30);
  const topic = clean(a.topic, 40).toLowerCase().replace(/\s+/g, "-");

  if (!keywords && !language && !topic && !days && !minStars) days = 7;

  return { count, keywords, language, topic, days, minStars };
}

const isoDaysAgo = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);

function formatStars(count) {
  if (count >= 1000) return (count / 1000).toFixed(1).replace(/\.0$/, "") + "k+";
  return String(count);
}

async function searchGitHub({ keywords, language, topic, days, minStars }, perPage, page = 1) {
  const parts = [];
  if (keywords) parts.push(keywords);
  if (language) parts.push(language.includes(" ") ? `language:"${language}"` : `language:${language}`);
  if (topic) parts.push(`topic:${topic}`);
  if (days) parts.push(`created:>=${isoDaysAgo(days)}`);
  if (minStars) parts.push(`stars:>=${minStars}`);
  parts.push("archived:false");
  const q = parts.join(" ");

  const headers = {
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "RepoVault-Trelons"
  };
  if (process.env.GITHUB_TOKEN) headers["Authorization"] = `Bearer ${process.env.GITHUB_TOKEN}`;

  const res = await fetch(
    `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${perPage}&page=${page}`,
    { headers }
  );

  if (!res.ok) {
    console.error("[trelons] GitHub error", res.status);
    const e = new Error(`Gagal mencari di GitHub (${res.status}).`);
    e.status = 502;
    if (res.status === 403 || res.status === 429) {
      e.message = "Limit pencarian GitHub tercapai. Tunggu sekitar 1 menit, atau isi GITHUB_TOKEN di Vercel.";
      e.status = 429;
    } else if (res.status === 422) {
      e.message = "Kriteria pencarian tidak valid untuk GitHub. Coba kalimat permintaan yang lebih sederhana.";
      e.status = 422;
    }
    throw e;
  }
  const data = await res.json();
  return data.items || [];
}

async function groqJson(apiKey, messages) {
  for (const model of modelOrder()) {
    const { response, data } = await requestModel(apiKey, model, messages);
    if (response.ok) {
      const raw = stripThink(data.choices?.[0]?.message?.content || "");
      try {
        const m = raw.match(/\{[\s\S]*\}/);
        return JSON.parse(m ? m[0] : raw);
      } catch {
        continue;
      }
    }
    const info = describeFailure(model, response, data);
    if (info.type === "auth") return null;
  }
  return null;
}

async function categorize(apiKey, items) {
  const fallback = items.map(() => DEFAULT_CATEGORY);
  if (items.length === 0) return fallback;

  const systemPrompt = `
Kamu mengkategorikan repository GitHub untuk RepoVault. Pilih SATU kategori untuk tiap repo, hanya dari:
- "UI Components": library/kit komponen UI, design system, template frontend, CSS, animasi, ikon.
- "Free APIs": daftar atau wrapper API publik/gratis, sumber data terbuka untuk dipakai di proyek.
- "Learning Roadmap": roadmap, tutorial, kursus, buku, awesome-list untuk belajar, persiapan interview.
- "Dev Tools": CLI, framework, library, build tool, tool AI/agent, dan semua yang tidak masuk tiga kategori lain.
Balas JSON valid saja: {"items":[{"i":0,"category":"Dev Tools"}]} dengan "i" = nomor urut repo.`;

  const list = items.map((r, i) => ({
    i,
    name: `${r.owner.login}/${r.name}`,
    language: r.language || "",
    topics: (r.topics || []).slice(0, 6),
    description: trunc(r.description, 120)
  }));

  const result = await groqJson(apiKey, [
    { role: "system", content: systemPrompt },
    { role: "user", content: JSON.stringify(list) }
  ]);
  if (!result || !Array.isArray(result.items)) return fallback;

  const out = [...fallback];
  for (const it of result.items) {
    const idx = Number(it?.i);
    if (Number.isInteger(idx) && idx >= 0 && idx < out.length && CATEGORIES.includes(it.category)) {
      out[idx] = it.category;
    }
  }
  return out;
}

async function buildAddRepos(apiKey, action, existingKeys) {
  const plan = normalizeAction(action);

  let widened = false;
  let found = 0;
  const fresh = [];
  const seen = new Set();

  const collect = async (criteria) => {
    for (let page = 1; page <= 3 && fresh.length < plan.count; page++) {
      const items = await searchGitHub(criteria, 100, page);
      found += items.length;
      for (const r of items) {
        const key = `${r.owner.login}/${r.name}`.toLowerCase();
        if (existingKeys.has(key) || seen.has(key)) continue;
        seen.add(key);
        fresh.push(r);
      }
      if (items.length < 100) break;
    }
  };

  await collect(plan);

  if (fresh.length < plan.count && plan.days && plan.days < 365) {
    await collect({ ...plan, days: Math.min(plan.days * 4, 365) });
    widened = true;
  }

  const chosen = fresh.slice(0, plan.count);
  const cats = await categorize(apiKey, chosen);

  const candidates = chosen.map((r, i) => ({
    url: r.html_url,
    name: r.name,
    owner: r.owner.login,
    category: cats[i],
    language: r.language || "Markdown",
    stars: formatStars(r.stargazers_count),
    description: r.description || "Tidak ada deskripsi di repository GitHub ini.",
    notes: ""
  }));

  let note;
  if (plan.days) {
    const shownDays = widened ? Math.min(plan.days * 4, 365) : plan.days;
    note =
      `Kriteria: repo yang dibuat ${shownDays} hari terakhir dengan bintang terbanyak` +
      (widened ? " (periode dilebarkan karena hasilnya kurang)" : "") +
      ". GitHub tidak punya API trending resmi, jadi ini perkiraan terdekat.";
  } else {
    note =
      "Kriteria: bintang terbanyak sesuai kata kunci yang diminta" +
      (plan.minStars ? ` (minimal ${plan.minStars} bintang)` : "") +
      ".";
  }
  note += ` GitHub mengembalikan ${found} repo, ${found - fresh.length} di antaranya sudah ada di vault.`;

  return { candidates, requested: plan.count, note };
}

/* ================= PEMBATAS PEMAKAIAN (RATE LIMIT) ================= */

const LIMITS = {
  guest: { max: 5, windowSec: 600, maxChars: 200 },
  user: { max: 20, windowSec: 600, maxChars: 500 }
};

const limiterConfigured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);

function clientIp(req) {
  // Header yang diisi Vercel (tidak bisa dipalsukan klien) diutamakan dibanding x-forwarded-for
  const h = req.headers || {};
  const vercel = String(h["x-vercel-forwarded-for"] || h["x-real-ip"] || "").split(",")[0].trim();
  const xf = String(h["x-forwarded-for"] || "").split(",")[0].trim();
  return (vercel || xf || req.socket?.remoteAddress || "unknown").slice(0, 64);
}

const waitText = (sec) => (sec >= 90 ? `${Math.ceil(sec / 60)} menit` : `${Math.max(5, Math.ceil(sec))} detik`);

// Cadangan in-memory bila RPC Supabase gagal (mencegah fail-open tanpa batas)
function hitMemoryFallback(ip) {
  const now = Date.now();
  const windowMs = 60000;
  // Bersihkan entri lama secara sederhana jika map membesar
  if (fallbackBuckets.size > 500) {
    for (const [k, v] of fallbackBuckets) {
      if (v.resetAt <= now) fallbackBuckets.delete(k);
    }
  }
  let entry = fallbackBuckets.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 1, resetAt: now + windowMs };
    fallbackBuckets.set(ip, entry);
    return { allowed: true, retryAfter: 60 };
  }
  entry.count += 1;
  const retryAfter = Math.max(5, Math.ceil((entry.resetAt - now) / 1000));
  return { allowed: entry.count <= FALLBACK_GUEST_MAX_PER_MIN, retryAfter };
}

async function hitLimiter(bucket, windowSec, max) {
  const url = String(process.env.SUPABASE_URL).replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const headers = { "Content-Type": "application/json", apikey: key };
    if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;
    const r = await fetch(`${url}/rest/v1/rpc/trelons_hit`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_bucket: bucket, p_window_seconds: windowSec, p_max: max }),
      signal: ctrl.signal
    });
    if (!r.ok) {
      console.error("[trelons] pembatas status:", r.status);
      return { ok: false };
    }
    const rows = await r.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row || typeof row.allowed !== "boolean") {
      console.error("[trelons] pembatas: format tidak dikenali");
      return { ok: false };
    }
    return { ok: true, allowed: row.allowed, retryAfter: Number(row.retry_after) || 60 };
  } catch (err) {
    console.error("[trelons] pembatas error:", err.name === "AbortError" ? "timeout" : "network");
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  // Header keamanan respons
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Validasi Origin
  if (!isOriginAllowed(req)) {
    return res.status(403).json({ error: "Akses ditolak." });
  }

  // Validasi Content-Type harus JSON
  const contentType = String(req.headers?.["content-type"] || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return res.status(400).json({ error: "Permintaan tidak valid." });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ error: "Permintaan tidak valid." });
  }

  const { userMessage, reposContext, chatHistory, accessToken } = body;
  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: "Layanan AI belum dikonfigurasi." });
  }

  // Validasi userMessage (batas mutlak 1–1000 karakter termasuk owner)
  if (typeof userMessage !== "string") {
    return res.status(400).json({ error: "Pesan tidak valid." });
  }
  const trimmedMsg = userMessage.trim();
  if (trimmedMsg.length < 1 || trimmedMsg.length > MAX_MSG_ABSOLUTE) {
    return res.status(400).json({ error: "Pesan harus antara 1 sampai 1000 karakter." });
  }

  // Validasi reposContext (array maks 2000 item)
  if (reposContext !== undefined && (!Array.isArray(reposContext) || reposContext.length > MAX_REPOS_CONTEXT)) {
    return res.status(400).json({ error: "Permintaan tidak valid." });
  }

  // Validasi chatHistory (array maks 10 item, role hanya user/assistant)
  if (chatHistory !== undefined) {
    if (!Array.isArray(chatHistory) || chatHistory.length > MAX_HISTORY_ITEMS) {
      return res.status(400).json({ error: "Permintaan tidak valid." });
    }
    const invalidHist = chatHistory.some(
      (m) => !m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string"
    );
    if (invalidHist) {
      return res.status(400).json({ error: "Permintaan tidak valid." });
    }
  }

  // Potong tiap field agar payload tetap ringan
  const cut = (s, n) => String(s || "").slice(0, n);
  const catalog = (Array.isArray(reposContext) ? reposContext : []).map((r) => ({
    id: r?.id,
    name: cut(r?.name, 100),
    owner: cut(r?.owner, 100),
    category: cut(r?.category, 40),
    language: cut(r?.language, 40),
    description: cut(r?.description, 110),
    notes: cut(r?.notes, 80),
    stars: cut(r?.stars, 20)
  }));
  const validIds = new Set(catalog.map((r) => r.id));
  const existingKeys = new Set(catalog.map((r) => `${r.owner}/${r.name}`.toLowerCase()));

  // Cek owner di server
  let isOwner = false;
  let ownerIssue = null;
  let loggedIn = false;
  let userId = null;
  if (accessToken && typeof accessToken === "string") {
    const v = await verifyOwner(accessToken);
    isOwner = v.owner;
    ownerIssue = v.issue;
    loggedIn = Boolean(v.loggedIn);
    userId = v.userId || null;
  }

  const tier = isOwner ? "owner" : loggedIn ? "user" : "guest";
  const limit = LIMITS[tier];
  const ip = clientIp(req);

  if (limit && trimmedMsg.length > limit.maxChars) {
    return res.status(413).json({
      error: `Pesan terlalu panjang (maksimal ${limit.maxChars} karakter${tier === "guest" ? " untuk tamu, Sign In untuk batas lebih besar" : ""}).`
    });
  }

  let limiterNotice = null;
  if (!limiterConfigured()) {
    limiterNotice = "Pembatas chat belum aktif: isi SUPABASE_SERVICE_KEY di Vercel dan jalankan SQL trelons_usage.";
    if (tier === "guest") {
      const fb = hitMemoryFallback(ip);
      if (!fb.allowed) {
        return res.status(429).json({
          error: `Terlalu banyak permintaan. Coba lagi sekitar ${waitText(fb.retryAfter)}.`
        });
      }
    }
  } else {
    // 1. Batas global harian (non-owner)
    const globalCfg = GLOBAL_DAILY_LIMITS[tier];
    if (globalCfg) {
      const gHit = await hitLimiter(`global:${tier}`, globalCfg.windowSec, globalCfg.max);
      if (gHit.ok && !gHit.allowed) {
        return res.status(429).json({ error: "Trelons sedang istirahat, coba lagi besok." });
      }
    }

    // 2. Batas per-IP / per-user
    const bucket = tier === "guest" ? `ip:${ip}` : `uid:${userId || "owner"}`;
    const hit = await hitLimiter(bucket, limit ? limit.windowSec : 600, limit ? limit.max : 100000);
    if (!hit.ok) {
      limiterNotice = "Pembatas chat gagal tersambung ke Supabase. Memakai cadangan memori.";
      if (tier === "guest") {
        const fb = hitMemoryFallback(ip);
        if (!fb.allowed) {
          return res.status(429).json({
            error: `Terlalu banyak permintaan. Coba lagi sekitar ${waitText(fb.retryAfter)}.`
          });
        }
      }
    } else if (!hit.allowed && limit) {
      const who = tier === "guest" ? "tamu" : "akunmu";
      return res.status(429).json({
        error:
          `Batas chat ${who} tercapai (${limit.max} pesan per ${limit.windowSec / 60} menit). Coba lagi sekitar ${waitText(hit.retryAfter)}` +
          (tier === "guest" ? ", atau Sign In untuk jatah lebih banyak." : ".")
      });
    }
  }

  const ownerNotice = isOwner ? [ownerIssue, limiterNotice].filter(Boolean).join(" ") || null : null;

  // Pencarian by owner / by nama repo / bintang terbanyak: disaring di server dulu, LLM hanya merangkai jawaban.
  // Perintah tambah repo milik owner tidak dicegat (tetap lewat alur lama).
  if (!(isOwner && hasOwnerAddIntent(trimmedMsg))) {
    const found = detectVaultSearch(catalog, trimmedMsg);
    if (found) {
      const out = await answerVaultSearch(apiKey, found, trimmedMsg);
      if (ownerNotice) out.owner_issue = ownerNotice;
      return res.status(200).json(out);
    }
  }

  const ownerBlock = isOwner
    ? `
5. MODE OWNER AKTIF: yang bicara adalah pemilik RepoVault. Selain dua mode di atas, kamu bisa MENAMBAHKAN repo baru dari GitHub ke vault.
   - Jika owner meminta menambah/mengambil/mengimpor repo dari GitHub (contoh: "tambahin 10 repo paling banyak star minggu ini"), tambahkan field "action" ke JSON:
   {"type":"add_repos","count":10,"keywords":"","language":"","topic":"","created_within_days":7,"min_stars":null}
   - count: jumlah yang diminta (default 10, maksimal ${MAX_ADD}).
   - keywords: kata kunci singkat bahasa Inggris untuk pencarian GitHub; kosongkan bila owner tidak menyebut tema.
   - language: bahasa pemrograman bila disebut, selain itu kosong.
   - topic: topik GitHub huruf kecil tanpa spasi bila relevan, selain itu kosong.
   - created_within_days: "hari ini"=1, "minggu ini"=7, "bulan ini"=30. Untuk "naik daun/viral/trending/baru" tanpa periode pakai 7. Isi null jika owner ingin yang terpopuler sepanjang masa.
   - min_stars: angka minimal bintang bila disebut, selain itu null.
   - Saat "action" diisi, "reply" cukup 1 kalimat konfirmasi singkat (teks polos) tentang apa yang akan dicari, dan "recommended_ids" harus [].
   - Jika owner TIDAK meminta menambah repo, jangan sertakan field "action".
`
    : "";

  const catSummary = categorySummary(catalog);
  const buildSystemPrompt = (picked) => `
Kamu adalah Trelons, asisten AI di RepoVault (hub kurasi resource developer). Kamu ngobrol seperti asisten AI pada umumnya: natural, ramah, santai, bahasa Indonesia, dan boleh menjawab selengkap yang dibutuhkan.

CARA MENJAWAB (tentukan sendiri dari isi pesan user):
1. OBROLAN UMUM: diskusi ide, curhat proyek, pertanyaan teknis/coding, minta saran arsitektur, belajar, atau ngobrol santai. Jawab bebas memakai pengetahuanmu sendiri seperti AI biasa, tanpa terikat data vault dan tanpa menolak. Tanggapi dulu apa yang user ceritakan, baru beri saran. Isi "recommended_ids": [] dan jangan memunculkan repo kecuali diminta. Boleh menawarkan di akhir, misalnya "Mau aku cariin repo yang cocok di RepoVault?".
2. PESAN SINGKAT / AMBIGU ("huh", "emang", "oke", "lanjut"): tanggapi natural sesuai obrolan sebelumnya. Itu BUKAN permintaan pencarian repo.
3. TERKAIT REPOVAULT: user meminta dicarikan atau direkomendasikan repo, menanyakan isi vault, bintang, kategori, atau bahasa repo tertentu. Jawab HANYA berdasarkan DATA_REPO_VAULT di bawah dan jangan pernah mengarang repo di luar daftar.
   - Pilih repo yang benar-benar relevan, maksimal 8, urut dari bintang terbanyak. Masukkan ID-nya ke "recommended_ids".
   - Repo terpilih otomatis tampil sebagai kartu (nama, deskripsi, bintang, tombol Lihat Repo) di bawah jawabanmu, jadi "reply" cukup 2-3 kalimat: jumlah repo, kenapa cocok dengan kebutuhan user, dan 1-2 nama teratas. Jangan menulis ulang seluruh daftar.
   - Jika tidak ada yang cocok, isi "recommended_ids": [] dan katakan jujur bahwa itu belum ada di RepoVault.

FORMAT JAWABAN: balas JSON valid SAJA (tanpa blok markdown) dengan struktur:
{
  "reply": "jawabanmu (bahasa Indonesia)",
  "recommended_ids": []
}

FORMAT TEKS "reply":
- Teks polos: jangan pakai tanda bintang (**), hashtag (#), atau simbol markdown lain.
- Pisahkan paragraf dengan baris kosong (\\n\\n) supaya tidak padat.
- Kalau ada poin bernomor, WAJIB tulis satu poin per baris dengan format "1. isi poin", lalu baris baru "2. isi poin", dan seterusnya. Setiap poin diawali di baris baru (\\n), jangan digabung dalam satu paragraf, dan jangan pakai bentuk "1)". Kalimat penutup ditaruh di paragraf terpisah setelah poin terakhir.

${ownerBlock}
DATA_REPO_VAULT (${picked.length} kandidat paling relevan dari total ${catalog.length} repo; format per baris: id|nama|owner|kategori|bahasa|deskripsi|catatan):
${picked.map((r) => [r.id, cell(r.name, 60), cell(r.owner, 40), cell(r.category, 30), cell(r.language, 20), cell(r.description, 110), cell(r.notes, 80)].join("|")).join("\n")}
Kategori di vault: ${catSummary}
`;

  let historyMessages = (Array.isArray(chatHistory) ? chatHistory : [])
    .slice(-4)
    .filter((m) => !m.content.trim().startsWith("⚠️"))
    .map((m) => ({ role: m.role, content: cut(m.content, 350) }));

  const lastUserMsg = [...historyMessages].reverse().find((m) => m.role === "user")?.content || "";
  const queryText = `${trimmedMsg} ${lastUserMsg}`;

  const assemble = (count, hist) => [
    { role: "system", content: buildSystemPrompt(pickCatalog(catalog, queryText, count)) },
    ...hist,
    { role: "user", content: `${trimmedMsg}\n\n(Balas hanya dengan JSON valid sesuai format di atas.)` }
  ];

  let pickCount = MAX_CANDIDATES;
  let messages = assemble(pickCount, historyMessages);
  const totalTokens = () => messages.reduce((n, m) => n + estTokens(m.content), 0);
  while (totalTokens() > MAX_INPUT_TOKENS && (historyMessages.length > 2 || pickCount > 4)) {
    if (historyMessages.length > 2) historyMessages = historyMessages.slice(1);
    else pickCount -= 2;
    messages = assemble(pickCount, historyMessages);
  }

  try {
    const errors = [];

    for (const model of modelOrder()) {
      const { response, data } = await requestModel(apiKey, model, messages);

      if (!response.ok) {
        const info = describeFailure(model, response, data);
        errors.push(info);
        console.error("[trelons] model gagal:", info.status, info.type);
        if (info.type === "auth") break;
        continue;
      }

      const rawContent = stripThink(data.choices?.[0]?.message?.content || "");
      if (!rawContent.trim()) {
        errors.push({ model, status: 200, type: "empty", message: "empty" });
        continue;
      }

      let parsed = {};
      try {
        const m = rawContent.match(/\{[\s\S]*\}/);
        parsed = JSON.parse(m ? m[0] : rawContent);
      } catch {
        const cleanedText = rawContent.replace(/```json|```/g, "").trim();
        if (cleanedText) {
          parsed = { reply: cleanedText, recommended_ids: [] };
        } else {
          errors.push({ model, status: 200, type: "bad_json", message: "bad_json" });
          continue;
        }
      }

      // Penjaga niat aksi owner: add_repos hanya jalan bila pesan memuat kata kerja niat tambah
      const wantsAddRepos = isOwner && parsed.action?.type === "add_repos" && hasOwnerAddIntent(trimmedMsg);

      if (wantsAddRepos && (!parsed.reply || typeof parsed.reply !== "string")) {
        parsed.reply = "Siap, aku carikan repo-nya sekarang.";
      }

      if (!parsed.reply || typeof parsed.reply !== "string") {
        errors.push({ model, status: 200, type: "empty_reply", message: "" });
        continue;
      }

      // Urutkan kartu dari bintang terbanyak (tidak bergantung urutan pilihan LLM)
      const starsById = new Map(catalog.map((r) => [Number(r.id), parseStars(r.stars)]));
      const ids = Array.isArray(parsed.recommended_ids)
        ? [...new Set(parsed.recommended_ids.map(Number).filter((id) => validIds.has(id)))]
            .sort((x, y) => (starsById.get(y) || 0) - (starsById.get(x) || 0))
        : [];

      const out = { reply: parsed.reply, recommended_ids: ids };
      if (ownerNotice) out.owner_issue = ownerNotice;

      if (wantsAddRepos) {
        try {
          out.recommended_ids = [];
          out.add_repos = await buildAddRepos(apiKey, parsed.action, existingKeys);
        } catch (err) {
          return res.status(err.status || 502).json({ error: err.message });
        }
      }

      return res.status(200).json(out);
    }

    console.error("[trelons] semua model gagal:", errors.map((e) => `${e.status}:${e.type}`).join(","));

    if (errors.length > 0) {
      let friendly = "Layanan AI sedang sibuk, coba lagi sebentar.";
      if (isOwner) {
        const has = (t) => errors.some((e) => e.type === t);
        if (has("auth")) {
          friendly = "API key Groq ditolak (salah / kedaluwarsa). Perbarui di Vercel.";
        } else if (has("rate_limit")) {
          const wait = Math.min(...errors.filter((e) => e.type === "rate_limit").map((e) => e.cool));
          const waitTxt = wait >= 90 ? `±${Math.ceil(wait / 60)} menit` : `±${Math.max(5, wait)} detik`;
          friendly = `Limit Groq tercapai di semua model aktif. Coba lagi sekitar ${waitTxt}.`;
        } else if (errors.every((e) => e.type === "too_large")) {
          friendly = "Katalog terlalu besar untuk batas token Groq.";
        } else {
          const main = errors.find((e) => e.type !== "model_gone") || errors[0];
          friendly = `Groq menolak permintaan (${main.model}): ${main.message || "status " + main.status}`;
        }
      }

      const respBody = { error: friendly };
      if (isOwner && process.env.TRELONS_DEBUG === "1") respBody.debug = errors;
      return res.status(502).json(respBody);
    }

    return res.status(200).json({
      reply: "Maaf, Trelons sedang memproses ulang permintaanmu.",
      recommended_ids: [],
      ...(ownerNotice ? { owner_issue: ownerNotice } : {})
    });
  } catch {
    console.error("[trelons] error tak terduga");
    return res.status(500).json({ error: "Gagal terhubung ke layanan AI. Coba lagi sebentar." });
  }
}
