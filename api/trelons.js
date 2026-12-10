// Model dicoba berurutan. Bisa dipaksa lewat env var GROQ_MODEL di Vercel.
// (llama-3.3-70b-versatile sudah nggak tersedia di akun lu, jadi dilepas)
const MODELS = [
  process.env.GROQ_MODEL,
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b"
].filter(Boolean);

async function callGroq(apiKey, model, systemPrompt, userMessage, useJsonMode) {
  const body = {
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userMessage }
    ],
    temperature: 0.3,
    max_tokens: 1500 // model reasoning butuh ruang ekstra sebelum jawaban JSON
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

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userMessage, reposContext } = req.body || {};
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
    description: cut(r.description, 140),
    notes: cut(r.notes, 100)
  }));
  const validIds = new Set(catalog.map((r) => r.id));

  const systemPrompt = `
Kamu adalah **Trelons**, AI Curator Agent resmi dari webapp **RepoVault** (Curated Developer Resource Hub).
Gaya bicaramu: ramah, teknis namun ringkas, membantu developer menemukan repository terbaik di dalam brankas RepoVault.

ATURAN KETAT:
1. Kamu HANYA boleh merekomendasikan repository yang ada di daftar DATA_REPO_VAULT di bawah ini. Jangan pernah mengarang repo di luar daftar.
2. Analisis kebutuhan user, lalu pilih maksimal 3 repo paling relevan dari DATA_REPO_VAULT.
3. Jawab dengan format JSON valid SAJA (tanpa markdown \`\`\`json) dengan struktur:
{
  "reply": "Penjelasan singkat dan ramah mengapa repo ini cocok untuk kebutuhan user (bahasa Indonesia)",
  "recommended_ids": [1, 2]
}
4. Jika tidak ada repo yang cocok sama sekali di brankas, isi "recommended_ids": [] dan jelaskan dengan sopan di "reply" bahwa koleksi tersebut belum tersedia di RepoVault, dan jangan bertele tele saat menjawab atau menjelaskan sesuatu, jelaskan atau jawab dengan jelas,tegas,ramah pada semua user.
5. ATURAN FORMAT TEKS "reply":
- JANGAN PERNAH menggunakan tanda bintang ganda (**), hashtag (#), atau simbol markdown apa pun di dalam "reply". Tulis teks polos yang bersih.
- Pisahkan kalimat pembuka dan setiap poin rekomendasi dengan baris baru ganda (\\n\\n) agar rapi dan tidak menumpuk dalam satu paragraf.
- Contoh format "reply" yang rapi:
Berikut repo yang cocok untuk kebutuhanmu:\\n\\n1. nama-repo — Penjelasan singkat satu kalimat.\\n\\n2. nama-repo-dua — Penjelasan singkat satu kalimat.

DATA_REPO_VAULT:
${JSON.stringify(catalog)}
`;

  try {
    let response, data;
    for (const model of MODELS) {
      let useJson = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        ({ response, data } = await callGroq(apiKey, model, systemPrompt, userMessage, useJson));
        if (response.ok) break;

        const msg = (data?.error?.message || "").toLowerCase();
        // Mode JSON nggak didukung model ini -> ulangi tanpa response_format
        if (response.status === 400 && useJson && (msg.includes("json") || msg.includes("response_format"))) {
          useJson = false;
          continue;
        }
        break;
      }
      if (response.ok) {
        console.log("[trelons] pakai model:", model);
        break;
      }
      const msg = (data?.error?.message || "").toLowerCase();
      const modelGone = response.status === 404 || msg.includes("does not exist") || msg.includes("decommissioned") || msg.includes("not found");
      if (!modelGone) break; // error lain (401/429/dll) -> jangan ganti model, tampilkan saja
      console.error("[trelons] model tidak tersedia, coba berikutnya:", model);
    }

    // Error dari Groq jangan ditelan: tampilkan penyebab aslinya
    if (!response.ok) {
      const detail = data?.error?.message || `status ${response.status}`;
      console.error("[trelons] Groq error", response.status, detail);

      let friendly = "Groq menolak permintaan: " + detail;
      if (response.status === 401) friendly = "API key Groq ditolak (salah / kedaluwarsa). Buat key baru di console.groq.com lalu update di Vercel.";
      else if (response.status === 429) friendly = "Limit Groq tercapai. Tunggu sebentar lalu coba lagi.";
      else if (response.status === 413) friendly = "Katalog terlalu besar untuk batas token Groq. Coba lagi atau kecilkan data.";

      return res.status(502).json({ error: friendly });
    }

    const rawContent = data.choices?.[0]?.message?.content || "{}";
    let parsed = {};
    try {
      const m = rawContent.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(m ? m[0] : rawContent);
    } catch {
      console.error("[trelons] Balasan bukan JSON valid:", rawContent.slice(0, 200));
    }

    // Buang id yang nggak ada di katalog (jaga-jaga model ngarang)
    const ids = Array.isArray(parsed.recommended_ids)
      ? parsed.recommended_ids.map(Number).filter((id) => validIds.has(id))
      : [];

    return res.status(200).json({
      reply: parsed.reply || "Maaf, Trelons sedang memproses ulang permintaanmu.",
      recommended_ids: ids
    });
  } catch (err) {
    console.error("[trelons] Gagal terhubung:", err);
    return res.status(500).json({ error: "Gagal terhubung ke otak Trelons: " + err.message });
  }
}
