// Env var tambahan untuk MODE OWNER (tambah repo dari GitHub lewat chat):
//   SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_EMAIL  (verifikasi owner di server)
//   GITHUB_TOKEN (opsional, token tanpa izin apa pun -> limit pencarian GitHub lebih besar)
// Env var untuk PEMBATAS PEMAKAIAN chat (rate limit):
//   SUPABASE_URL (sama seperti di atas) + SUPABASE_SERVICE_KEY (rahasia, HANYA di Vercel, jangan di js/config.js)
//   Tabel + fungsi SQL-nya: trelons_usage / trelons_hit (lihat SQL yang dikirim terpisah)

// [BARU] Failover antar model butuh waktu lebih lama dari default function Vercel.
export const config = { maxDuration: 30 };

// [UBAH] Model dicoba berurutan. Bisa dipaksa lewat env var GROQ_MODEL di Vercel.
// Daftar dirapikan ke model yang masih aktif di tier gratis Groq (kuota tiap model terpisah).
// Dibuang karena sudah pensiun / keluar dari tier gratis: gemma2-9b-it, llama-3.1-8b-instant,
// llama-3.3-70b-versatile, qwen/qwen3-32b.
// Cek daftar aktif akunmu kapan saja: GET https://api.groq.com/openai/v1/models
const MODELS = [...new Set([
  process.env.GROQ_MODEL,
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b"
].filter(Boolean))];

// [BARU] Budget token. Free tier ±8K TPM per model dan Groq menghitung (input + max_tokens) di muka.
const MAX_INPUT_TOKENS = 3000;
const MAX_CANDIDATES = 12;
const estTokens = (s) => Math.ceil(String(s || "").length / 3);
const stripThink = (s) => String(s || "").replace(/<think>[\s\S]*?<\/think>/gi, "");

// [UBAH] callGroq: max_tokens 1000 -> 800, timeout, error jaringan tidak melempar exception,
// dan parameter ke-5 (withExtras) untuk varian request yang lebih polos.
async function callGroq(apiKey, model, messages, useJsonMode, withExtras = true) {
  const body = {
    model,
    messages,
    temperature: 0.4,
    max_tokens: 800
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

/* ================= [BARU] FAILOVER MULUS: cooldown, klasifikasi error, varian request ================= */

// Model yang baru gagal di-skip sementara (berlaku selama instance Vercel masih hangat)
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
  // Semua sedang cooldown: coba satu yang paling cepat pulih
  return [...MODELS].sort((a, b) => (cooldown.get(a) || 0) - (cooldown.get(b) || 0)).slice(0, 1);
}

// Catat penyebab gagal PER MODEL (tidak saling menimpa) + set cooldown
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

// Satu model, tiga varian: (1) json_object + extras, (2) tanpa response_format, (3) polos.
// Lanjut ke varian berikutnya HANYA jika Groq membalas HTTP 400.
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
    // json_validate_failed: isi generasi yang gagal validasi masih bisa dipakai
    salvage = result.data?.error?.failed_generation || salvage;
  }
  if (salvage) {
    return { response: { ok: true, status: 200 }, data: { choices: [{ message: { content: salvage } }] } };
  }
  return result;
}

/* ================= [BARU] HEMAT TOKEN: kirim hanya repo yang relevan, format ringkas ================= */

const STOP = new Set([
  "yang", "dan", "atau", "untuk", "dengan", "dari", "ini", "itu", "ada", "apa", "apakah", "bisa", "tolong",
  "mau", "ingin", "cari", "carikan", "berikan", "kasih", "minta", "saya", "aku", "kamu", "dong", "nih", "deh",
  "the", "and", "for", "with", "you", "can", "please", "repo", "repository", "rekomendasi", "rekomendasikan",
  "buat", "di", "ke", "halo", "hai", "hi", "hello"
]);
// Kategori di DB berbahasa Inggris, user/tombol cepat berbahasa Indonesia
const ALIAS = {
  komponen: "components", gratis: "free", belajar: "learning", pelajari: "learning",
  alat: "tools", perkakas: "tools", tampilan: "ui", desain: "design"
};

const tokenize = (s) =>
  String(s || "").toLowerCase().split(/[^a-z0-9#+.]+/).filter((w) => w.length >= 2 && !STOP.has(w));

const tokHit = (arr, t) =>
  arr.some((w) => w === t || (t.length >= 3 && w.length >= 3 && (w.startsWith(t) || t.startsWith(w))));

function pickCatalog(catalog, queryText, max) {
  const q = new Set();
  tokenize(queryText).forEach((t) => { q.add(t); if (ALIAS[t]) q.add(ALIAS[t]); });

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

/* ================= MODE OWNER: tambah repo dari GitHub ================= */

const CATEGORIES = ["UI Components", "Free APIs", "Learning Roadmap", "Dev Tools"];
const DEFAULT_CATEGORY = "Dev Tools";
const MAX_ADD = 25;

const trunc = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);

// Verifikasi di server bahwa token sesi Supabase milik email owner
async function verifyOwner(token) {
  const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = process.env.SUPABASE_ANON_KEY;
  const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();

  if (!url || !anon || !adminEmail) {
    return { owner: false, issue: "Mode owner belum aktif: isi SUPABASE_URL, SUPABASE_ANON_KEY, dan ADMIN_EMAIL di Vercel, lalu redeploy." };
  }
  try {
    const r = await fetch(`${url}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anon }
    });
    if (!r.ok) return { owner: false, issue: "Sesi login owner tidak valid. Coba Sign Out lalu Sign In lagi." };
    const user = await r.json();
    return {
      owner: String(user.email || "").toLowerCase() === adminEmail,
      loggedIn: Boolean(user.id),
      userId: user.id || null,
      issue: null
    };
  } catch (err) {
    console.error("[trelons] verifikasi owner gagal:", err);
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

  // Permintaan tanpa kriteria sama sekali -> repo baru minggu ini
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
      e.message = "Limit pencarian GitHub tercapai. Tunggu sekitar 1 menit, atau isi GITHUB_TOKEN di Vercel supaya limitnya naik.";
      e.status = 429;
    } else if (res.status === 422) {
      e.message = "Kriteria pencarian tidak valid untuk GitHub. Coba kalimat permintaan yang lebih sederhana.";
      e.status = 422;
    }
    throw e;
  }
  const data = await res.json();
  console.log("[trelons] GitHub q:", q, "page", page, "-> hasil:", (data.items || []).length);
  return data.items || [];
}

// Panggil Groq untuk tugas kecil (hasil JSON) dengan fallback antar model; null kalau semua gagal
// [UBAH] memakai requestModel/modelOrder (varian request + cooldown) menggantikan loop attempt lama
async function groqJson(apiKey, messages) {
  for (const model of modelOrder()) {
    const { response, data } = await requestModel(apiKey, model, messages);
    if (response.ok) {
      const raw = stripThink(data.choices?.[0]?.message?.content || "");
      try {
        const m = raw.match(/\{[\s\S]*\}/);
        return JSON.parse(m ? m[0] : raw);
      } catch {
        continue; // bukan JSON -> coba model berikutnya
      }
    }
    const info = describeFailure(model, response, data);
    if (info.type === "auth") return null;
  }
  return null;
}

// Kategori otomatis per repo; kalau AI gagal, semua jatuh ke kategori default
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
  console.log("[trelons] add_repos plan:", JSON.stringify(plan));

  // [UBAH] Dulu hanya 1 halaman (count x 4 repo teratas). Kalau repo-repo teratas sudah ada di vault,
  // hasilnya kosong. Sekarang lanjut ke halaman berikutnya (maks 3 halaman) sampai cukup repo baru.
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

  // Kurang dari yang diminta? lebarkan periode sekali (4x lebih lama, maks 1 tahun)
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
  // [BARU] Biar kelihatan kenapa hasilnya kosong: GitHub tidak menemukan, atau semuanya sudah ada di vault
  note += ` GitHub mengembalikan ${found} repo, ${found - fresh.length} di antaranya sudah ada di vault.`;

  return { candidates, requested: plan.count, note };
}

/* ================= [BARU] PEMBATAS PEMAKAIAN CHAT (rate limit) ================= */

// Public (belum login) dikenali lewat IP, user login lewat id akunnya, owner tidak dibatasi.
const LIMITS = {
  guest: { max: 5, windowSec: 600, maxChars: 200 },
  user: { max: 20, windowSec: 600, maxChars: 500 }
};

const limiterConfigured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY);

function clientIp(req) {
  const xf = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return (xf || String(req.headers?.["x-real-ip"] || "") || req.socket?.remoteAddress || "unknown").slice(0, 64);
}

const waitText = (sec) => (sec >= 90 ? `${Math.ceil(sec / 60)} menit` : `${Math.max(5, Math.ceil(sec))} detik`);

// Catat 1 pemakaian + cek batas secara atomik lewat fungsi SQL trelons_hit.
// Gagal tersambung -> ok:false (pemanggil memilih tetap melayani, supaya Trelons tidak ikut mati).
async function hitLimiter(bucket, windowSec, max) {
  const url = String(process.env.SUPABASE_URL).replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_KEY;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    // Key format lama (JWT, eyJ...) dikirim juga sebagai Bearer; key format baru (sb_secret_...) cukup lewat apikey
    const headers = { "Content-Type": "application/json", apikey: key };
    if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;
    const r = await fetch(`${url}/rest/v1/rpc/trelons_hit`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_bucket: bucket, p_window_seconds: windowSec, p_max: max }),
      signal: ctrl.signal
    });
    if (!r.ok) {
      console.error("[trelons] pembatas gagal:", r.status, (await r.text()).slice(0, 200));
      return { ok: false };
    }
    const rows = await r.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row || typeof row.allowed !== "boolean") {
      console.error("[trelons] pembatas: format balasan tidak dikenali", JSON.stringify(rows).slice(0, 200));
      return { ok: false };
    }
    return { ok: true, allowed: row.allowed, retryAfter: Number(row.retry_after) || 60 };
  } catch (err) {
    console.error("[trelons] pembatas error:", err.name === "AbortError" ? "timeout" : err.message);
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userMessage, reposContext, chatHistory, accessToken } = req.body || {};
  const apiKey = process.env.GROQ_API_KEY; // Disimpan aman di Vercel Environment Variables

  if (!apiKey) {
    return res.status(500).json({
      error: "API Key Trelons belum dikonfigurasi di server Vercel."
    });
  }

  if (!userMessage || typeof userMessage !== "string") {
    return res.status(400).json({ error: "Pesan kosong." });
  }

  // Padatkan katalog biar nggak melewati batas token Groq (tier gratis)
  const cut = (s, n) => String(s || "").slice(0, n);
  const catalog = (Array.isArray(reposContext) ? reposContext : []).map((r) => ({
    id: r.id,
    name: r.name,
    owner: r.owner,
    category: r.category,
    language: r.language,
    description: cut(r.description, 110),
    notes: cut(r.notes, 80)
  }));
  const validIds = new Set(catalog.map((r) => r.id));
  const existingKeys = new Set(catalog.map((r) => `${r.owner}/${r.name}`.toLowerCase()));

  // Cek owner di server (bukan percaya kiriman browser)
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

  // [BARU] Pembatas pemakaian: panjang pesan lalu jumlah pesan per 10 menit (owner tidak dibatasi)
  const tier = isOwner ? "owner" : loggedIn ? "user" : "guest";
  const limit = LIMITS[tier]; // undefined untuk owner

  if (limit && userMessage.length > limit.maxChars) {
    return res.status(413).json({
      error: `Pesan terlalu panjang (maksimal ${limit.maxChars} karakter${tier === "guest" ? " untuk tamu, Sign In untuk batas lebih besar" : ""}).`
    });
  }

  let limiterNotice = null; // hanya ditampilkan ke owner
  if (!limiterConfigured()) {
    limiterNotice = "Pembatas chat belum aktif: isi SUPABASE_SERVICE_KEY di Vercel dan jalankan SQL tabel trelons_usage, lalu redeploy.";
  } else {
    const bucket = tier === "guest" ? `ip:${clientIp(req)}` : `uid:${userId || "owner"}`;
    // Owner tetap dicatat (batas sangat tinggi) supaya salah setting kelihatan di chat owner
    const hit = await hitLimiter(bucket, limit ? limit.windowSec : 600, limit ? limit.max : 100000);
    if (!hit.ok) {
      limiterNotice = "Pembatas chat gagal tersambung ke Supabase. Cek SQL trelons_usage/trelons_hit dan SUPABASE_SERVICE_KEY.";
    } else if (!hit.allowed && limit) {
      const who = tier === "guest" ? "tamu" : "akunmu";
      return res.status(429).json({
        error:
          `Batas chat ${who} tercapai (${limit.max} pesan per ${limit.windowSec / 60} menit). Coba lagi sekitar ${waitText(hit.retryAfter)}` +
          (tier === "guest" ? ", atau Sign In untuk jatah lebih banyak." : ".")
      });
    }
  }
  const ownerNotice = isOwner ? [ownerIssue, limiterNotice].filter(Boolean).join(" ") || null : ownerIssue;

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

  // [UBAH] Prompt dibungkus fungsi supaya daftar repo (kandidat) bisa dipangkas sesuai budget token.
  // Isi aturan prompt TIDAK diubah; hanya bagian DATA_REPO_VAULT di bawah yang formatnya diringkas.
  const catSummary = categorySummary(catalog);
  const buildSystemPrompt = (picked) => `
Kamu adalah Trelons, AI Assistant & Curator Agent resmi dari webapp RepoVault (Curated Developer Resource Hub).
Gaya bicaramu: ramah, asik diajak diskusi, teknis namun ringkas, dan tidak bertele-tele.

ATURAN KETAT (DETEKSI NIAT USER):
1. MODE KONSULTASI / OBROLAN UMUM:
   - Jika user sedang bertanya-tanya, konsultasi teknis/coding, menanyakan status gratis/lisensi repo yang sebelumnya dibahas, mengobrol santai, atau meminta jawaban tanpa mengirim daftar repo:
   - Jawab pertanyaan user secara langsung, jelas, tegas, dan ramah sesuai konteks percakapan sebelumnya.
   - WAJIB isi "recommended_ids": [] (JANGAN rekomendasikan atau memunculkan kartu repo jika user tidak sedang meminta dicarikan repo).

2. MODE PENCARI & KURATOR REPO:
   - Hanya jika user meminta dicarikan repository, butuh referensi project/tool tertentu, atau menekan tombol topik cepat:
   - Kamu HANYA boleh merekomendasikan repository yang ada di daftar DATA_REPO_VAULT di bawah ini (maksimal 3 repo paling relevan). Jangan pernah mengarang repo di luar daftar.
   - Masukkan ID repo terpilih ke "recommended_ids".
   - Di dalam "reply", jelaskan setiap repo yang dipilih mencakup: nama repo, alasan kenapa repo tersebut dipilih sesuai kebutuhan user, serta kegunaan utamanya.
   - Jika tidak ada repo yang cocok sama sekali di brankas, isi "recommended_ids": [] dan jelaskan dengan sopan di "reply" bahwa koleksi tersebut belum tersedia di RepoVault.

3. Jawab dengan format JSON valid SAJA (tanpa markdown \`\`\`json) dengan struktur:
{
  "reply": "Jawaban kamu (bahasa Indonesia)",
  "recommended_ids": []
}

4. ATURAN FORMAT TEKS "reply":
- JANGAN PERNAH menggunakan tanda bintang ganda (**), hashtag (#), atau simbol markdown apa pun di dalam "reply". Tulis teks polos yang bersih.
- Pisahkan kalimat pembuka dan setiap poin rekomendasi dengan baris baru ganda (\\n\\n) agar rapi dan tidak menumpuk dalam satu paragraf.

${ownerBlock}
DATA_REPO_VAULT (${picked.length} kandidat paling relevan dari total ${catalog.length} repo; format per baris: id|nama|owner|kategori|bahasa|deskripsi|catatan):
${picked.map((r) => [r.id, cell(r.name, 60), cell(r.owner, 40), cell(r.category, 30), cell(r.language, 20), cell(r.description, 110), cell(r.notes, 80)].join("|")).join("\n")}
Kategori di vault: ${catSummary}
`;

  // [UBAH] error bubble ("⚠️ ...") tidak ikut dikirim sebagai riwayat
  let historyMessages = (Array.isArray(chatHistory) ? chatHistory : [])
    .slice(-4)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .filter((m) => !m.content.trim().startsWith("⚠️"))
    .map((m) => ({ role: m.role, content: cut(m.content, 350) }));

  // [BARU] Pilih kandidat berdasarkan pesan user + pesan user sebelumnya (supaya follow-up tetap nyambung)
  const lastUserMsg = [...historyMessages].reverse().find((m) => m.role === "user")?.content || "";
  const queryText = `${userMessage} ${lastUserMsg}`;

  // [UBAH] "json" ditulis eksplisit di pesan user (syarat response_format: json_object di Groq)
  const assemble = (count, hist) => [
    { role: "system", content: buildSystemPrompt(pickCatalog(catalog, queryText, count)) },
    ...hist,
    { role: "user", content: `${userMessage}\n\n(Balas hanya dengan JSON valid sesuai format di atas.)` }
  ];

  // [BARU] Pangkas riwayat lalu jumlah kandidat sampai muat budget token
  let pickCount = MAX_CANDIDATES;
  let messages = assemble(pickCount, historyMessages);
  const totalTokens = () => messages.reduce((n, m) => n + estTokens(m.content), 0);
  while (totalTokens() > MAX_INPUT_TOKENS && (historyMessages.length > 2 || pickCount > 4)) {
    if (historyMessages.length > 2) historyMessages = historyMessages.slice(1);
    else pickCount -= 2;
    messages = assemble(pickCount, historyMessages);
  }

  try {
    // [UBAH] Failover: error dicatat PER MODEL supaya error asli tidak tertimpa model cadangan terakhir
    const errors = [];

    for (const model of modelOrder()) {
      const { response, data } = await requestModel(apiKey, model, messages);

      if (!response.ok) {
        const info = describeFailure(model, response, data);
        errors.push(info);
        console.error("[trelons] model gagal/limit, pindah ke model berikutnya:", model, info.status, info.type, info.message);
        if (info.type === "auth") break; // error autentikasi (401) -> semua model pakai key yang sama
        continue;
      }

      const rawContent = stripThink(data.choices?.[0]?.message?.content || "");
      if (!rawContent.trim()) {
        console.warn("[trelons] model mengembalikan jawaban kosong, pindah ke model berikutnya:", model);
        errors.push({ model, status: 200, type: "empty", message: `finish_reason=${data.choices?.[0]?.finish_reason}` });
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
          console.error("[trelons] Balasan bukan JSON valid, pindah ke model berikutnya:", model, rawContent.slice(0, 200));
          errors.push({ model, status: 200, type: "bad_json", message: rawContent.slice(0, 120) });
          continue;
        }
      }

      if (isOwner && parsed.action?.type === "add_repos" && (!parsed.reply || typeof parsed.reply !== "string")) {
        parsed.reply = "Siap, aku carikan repo-nya sekarang.";
      }

      if (!parsed.reply || typeof parsed.reply !== "string") {
        console.warn("[trelons] field reply kosong, pindah ke model berikutnya:", model);
        errors.push({ model, status: 200, type: "empty_reply", message: "" });
        continue;
      }

      // Buang id yang nggak ada di katalog (jaga-jaga model ngarang)
      const ids = Array.isArray(parsed.recommended_ids)
        ? parsed.recommended_ids.map(Number).filter((id) => validIds.has(id))
        : [];

      console.log("[trelons] pakai model:", model);
      const out = { reply: parsed.reply, recommended_ids: ids };
      if (ownerNotice) out.owner_issue = ownerNotice;

      // Owner minta tambah repo dari GitHub -> kirim kandidat, browser owner yang menyimpannya
      if (isOwner && parsed.action?.type === "add_repos") {
        try {
          out.recommended_ids = [];
          out.add_repos = await buildAddRepos(apiKey, parsed.action, existingKeys);
        } catch (err) {
          return res.status(err.status || 502).json({ error: err.message });
        }
      }

      return res.status(200).json(out);
    }

    // [UBAH] Semua model gagal: catat detail per model (lihat Vercel > Logs) dan tampilkan PENYEBAB UTAMA,
    // bukan error milik model cadangan paling akhir.
    console.error("[trelons] semua model gagal:", JSON.stringify(errors));

    if (errors.length > 0) {
      const has = (t) => errors.some((e) => e.type === t);
      let friendly;
      if (has("auth")) {
        friendly = "API key Groq ditolak (salah / kedaluwarsa). Buat key baru di console.groq.com lalu update di Vercel.";
      } else if (has("rate_limit")) {
        const wait = Math.min(...errors.filter((e) => e.type === "rate_limit").map((e) => e.cool));
        const waitTxt = wait >= 90 ? `±${Math.ceil(wait / 60)} menit` : `±${Math.max(5, wait)} detik`;
        friendly = `Limit Groq tercapai di semua model aktif. Coba lagi sekitar ${waitTxt}.`;
      } else if (errors.every((e) => e.type === "too_large")) {
        friendly = "Katalog terlalu besar untuk batas token Groq. Coba lagi atau kecilkan data.";
      } else {
        const main = errors.find((e) => e.type !== "model_gone") || errors[0];
        friendly = `Groq menolak permintaan (${main.model}): ${main.message || "status " + main.status}`;
      }

      const body = { error: friendly };
      if (process.env.TRELONS_DEBUG === "1") body.debug = errors; // aktifkan sementara saat debugging
      return res.status(502).json(body);
    }

    return res.status(200).json({
      reply: "Maaf, Trelons sedang memproses ulang permintaanmu.",
      recommended_ids: [],
      ...(ownerNotice ? { owner_issue: ownerNotice } : {})
    });
  } catch (err) {
    console.error("[trelons] Gagal terhubung:", err);
    return res.status(500).json({ error: "Gagal terhubung ke otak Trelons: " + err.message });
  }
}
