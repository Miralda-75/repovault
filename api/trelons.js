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

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userMessage, reposContext, chatHistory } = req.body || {};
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

      if (!parsed.reply || typeof parsed.reply !== "string") {
        console.warn("[trelons] field reply kosong, pindah ke model berikutnya:", model);
        continue;
      }

      // Buang id yang nggak ada di katalog (jaga-jaga model ngarang)
      const ids = Array.isArray(parsed.recommended_ids)
        ? parsed.recommended_ids.map(Number).filter((id) => validIds.has(id))
        : [];

      console.log("[trelons] pakai model:", model);
      return res.status(200).json({
        reply: parsed.reply,
        recommended_ids: ids
      });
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
      recommended_ids: []
    });
  } catch (err) {
    console.error("[trelons] Gagal terhubung:", err);
    return res.status(500).json({ error: "Gagal terhubung ke otak Trelons: " + err.message });
  }
}
