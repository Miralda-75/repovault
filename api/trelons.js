// Env var tambahan untuk MODE OWNER (tambah repo dari GitHub lewat chat):
//   SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_EMAIL  (verifikasi owner di server)
//   GITHUB_TOKEN (opsional, token tanpa izin apa pun -> limit pencarian GitHub lebih besar)

// Model dicoba berurutan. Bisa dipaksa lewat env var GROQ_MODEL di Vercel.
// (llama-3.3-70b-versatile sudah nggak tersedia di akun lu, jadi dilepas)
const MODELS = [
  process.env.GROQ_MODEL,
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant",
  "openai/gpt-oss-120b",
  "qwen/qwen3-32b",
  "qwen/qwen3.8-27b",
  "gemma2-9b-it"
].filter(Boolean);

async function callGroq(apiKey, model, messages, useJsonMode) {
  const body = {
    model,
    messages,
    temperature: 0.4,
    max_tokens: 1000
  };
  if (model.startsWith("openai/gpt-oss")) body.reasoning_effort = "low";
  if (useJsonMode) body.response_format = { type: "json_object" };

  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`
    },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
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
    return { owner: String(user.email || "").toLowerCase() === adminEmail, issue: null };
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

async function searchGitHub({ keywords, language, topic, days, minStars }, perPage) {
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
    `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${perPage}`,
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
  return data.items || [];
}

// Panggil Groq untuk tugas kecil (hasil JSON) dengan fallback antar model; null kalau semua gagal
async function groqJson(apiKey, messages) {
  for (const model of MODELS) {
    let useJson = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { response, data } = await callGroq(apiKey, model, messages, useJson);
      if (response.ok) {
        const raw = data.choices?.[0]?.message?.content || "";
        try {
          const m = raw.match(/\{[\s\S]*\}/);
          return JSON.parse(m ? m[0] : raw);
        } catch {
          break; // bukan JSON -> coba model berikutnya
        }
      }
      const msg = (data?.error?.message || "").toLowerCase();
      if (response.status === 400 && useJson && (msg.includes("json") || msg.includes("response_format"))) {
        useJson = false;
        continue;
      }
      if (response.status === 401) return null;
      break;
    }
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
  const perPage = Math.min(100, plan.count * 4);

  const pick = (items) =>
    items.filter((r) => !existingKeys.has(`${r.owner.login}/${r.name}`.toLowerCase()));

  let widened = false;
  let fresh = pick(await searchGitHub(plan, perPage));

  // Kurang dari yang diminta? lebarkan periode sekali (4x lebih lama, maks 1 tahun)
  if (fresh.length < plan.count && plan.days && plan.days < 365) {
    fresh = pick(await searchGitHub({ ...plan, days: Math.min(plan.days * 4, 365) }, perPage));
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
    note = "Kriteria: bintang terbanyak sesuai kata kunci yang diminta.";
  }

  return { candidates, requested: plan.count, note };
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
  if (accessToken && typeof accessToken === "string") {
    const v = await verifyOwner(accessToken);
    isOwner = v.owner;
    ownerIssue = v.issue;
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

  const systemPrompt = `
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
DATA_REPO_VAULT:
${JSON.stringify(catalog)}
`;

  const historyMessages = (Array.isArray(chatHistory) ? chatHistory : [])
    .slice(-4)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: cut(m.content, 350) }));

  const messages = [
    { role: "system", content: systemPrompt },
    ...historyMessages,
    { role: "user", content: userMessage }
  ];

  try {
    let response, data;
    for (const model of MODELS) {
      let useJson = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        ({ response, data } = await callGroq(apiKey, model, messages, useJson));
        if (response.ok) break;

        const msg = (data?.error?.message || "").toLowerCase();
        // Mode JSON nggak didukung model ini -> ulangi tanpa response_format
        if (response.status === 400 && useJson && (msg.includes("json") || msg.includes("response_format"))) {
          useJson = false;
          continue;
        }
        break;
      }

      if (!response.ok) {
        if (response.status === 401) break; // error autentikasi (401) -> langsung tampilkan
        console.error("[trelons] model gagal/limit, pindah ke model berikutnya:", model, response.status);
        continue;
      }

      const rawContent = data.choices?.[0]?.message?.content || "";
      if (!rawContent.trim()) {
        console.warn("[trelons] model mengembalikan jawaban kosong, pindah ke model berikutnya:", model);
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
          continue;
        }
      }

      if (isOwner && parsed.action?.type === "add_repos" && (!parsed.reply || typeof parsed.reply !== "string")) {
        parsed.reply = "Siap, aku carikan repo-nya sekarang.";
      }

      if (!parsed.reply || typeof parsed.reply !== "string") {
        console.warn("[trelons] field reply kosong, pindah ke model berikutnya:", model);
        continue;
      }

      // Buang id yang nggak ada di katalog (jaga-jaga model ngarang)
      const ids = Array.isArray(parsed.recommended_ids)
        ? parsed.recommended_ids.map(Number).filter((id) => validIds.has(id))
        : [];

      console.log("[trelons] pakai model:", model);
      const out = { reply: parsed.reply, recommended_ids: ids };
      if (ownerIssue) out.owner_issue = ownerIssue;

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

    // Error dari Groq jangan ditelan: tampilkan penyebab aslinya jika SEMUA model gagal
    if (!response?.ok) {
      const detail = data?.error?.message || `status ${response?.status || 500}`;
      console.error("[trelons] Groq error", response?.status, detail);

      let friendly = "Groq menolak permintaan: " + detail;
      if (response?.status === 401) friendly = "API key Groq ditolak (salah / kedaluwarsa). Buat key baru di console.groq.com lalu update di Vercel.";
      else if (response?.status === 429) friendly = "Limit Groq tercapai di semua model. Tunggu sebentar lalu coba lagi.";
      else if (response?.status === 413) friendly = "Katalog terlalu besar untuk batas token Groq. Coba lagi atau kecilkan data.";

      return res.status(502).json({ error: friendly });
    }

    return res.status(200).json({
      reply: "Maaf, Trelons sedang memproses ulang permintaanmu.",
      recommended_ids: [],
      ...(ownerIssue ? { owner_issue: ownerIssue } : {})
    });
  } catch (err) {
    console.error("[trelons] Gagal terhubung:", err);
    return res.status(500).json({ error: "Gagal terhubung ke otak Trelons: " + err.message });
  }
}
