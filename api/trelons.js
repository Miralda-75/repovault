export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { userMessage, reposContext } = req.body;
  const apiKey = process.env.GROQ_API_KEY; // Disimpan aman di Vercel Environment Variables

  if (!apiKey) {
    return res.status(500).json({
      error: "API Key Trelons belum dikonfigurasi di server Vercel."
    });
  }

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

DATA_REPO_VAULT:
${JSON.stringify(reposContext)}
`;

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userMessage }
        ],
        temperature: 0.3,
        response_format: { type: "json_object" }
      })
    });

    const data = await response.json();
    const rawContent = data.choices?.[0]?.message?.content || "{}";
    const parsed = JSON.parse(rawContent);

    return res.status(200).json({
      reply: parsed.reply || "Maaf, Trelons sedang memproses ulang permintaanmu.",
      recommended_ids: Array.isArray(parsed.recommended_ids) ? parsed.recommended_ids : []
    });
  } catch (err) {
    return res.status(500).json({ error: "Gagal terhubung ke otak Trelons: " + err.message });
  }
}
