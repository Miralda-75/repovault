// Trelons AI — halaman penuh (<section id="trelonsView">), dibuka dari menu samping lewat app.js.
// options (opsional, untuk mode Owner "tambah repo dari GitHub" & verifikasi login user):
//   isOwner()         -> true kalau yang login adalah owner (menentukan chip template yang tampil)
//   getAccessToken()  -> token sesi Supabase user yang login (diverifikasi di server)
//   addRepo(payload)  -> simpan 1 repo ke Supabase (db.addRepo)
//   refresh()         -> muat ulang daftar repo setelah selesai menambah
//   getOwnerStats()   -> (Tahap 2) statistik Owner Console; dipakai chip owner untuk menjawab langsung dari data
//   onChat()          -> (Tahap 2) dipanggil tiap chat ke server berhasil (penghitung pemakaian harian)
//   onNoResult(text)  -> (Tahap 2) dipanggil bila pesan bernada "cari" tidak menemukan repo
// Mengembalikan { refreshChips(), focusInput() } untuk dipanggil app.js.

const ICONS = {
  arrow: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  chart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>`,
  bulb: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>`,
  star: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.2 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z"/></svg>`,
  users: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3c2.2.6 3.5 2.5 3.5 5.7"/></svg>`,
  spark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5c.8 5.5 3.9 8.7 9.5 9.5-5.6.8-8.7 4-9.5 9.5-.8-5.5-3.9-8.7-9.5-9.5 5.6-.8 8.7-4 9.5-9.5z"/></svg>`,
  book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`
};

// Chip template untuk OWNER (simulasi pertanyaan owner)
const OWNER_CHIPS = [
  { label: "Performa website", prompt: "Bagaimana performa website hari ini?", icon: "chart", stat: "performance" },
  { label: "Apa yang paling dicari", prompt: "Apa yang paling dicari pengguna?", icon: "bulb", stat: "searched" },
  { label: "Repo paling populer", prompt: "Repo apa yang paling populer?", icon: "star", stat: "popular" },
  { label: "Statistik pengunjung", prompt: "Tampilkan statistik pengunjung website", icon: "users", stat: "visitors" }
];

// Chip template untuk USER BIASA / TAMU (pencarian repo)
const GUEST_CHIPS = [
  { label: "Cariin repo AI", prompt: "Cariin repo AI", icon: "spark" },
  { label: "Repo paling banyak bintang", prompt: "Repo paling banyak bintang", icon: "star" },
  { label: "Repo buat pemula", prompt: "Repo buat pemula", icon: "book" },
  { label: "Cariin repo OpenClaw", prompt: "Cariin repo OpenClaw", icon: "search" }
];

/* ---------- Jawaban chip owner (dari statistik, tanpa memanggil AI) ---------- */

const SEARCH_INTENT = /\b(?:cari(?:in|kan|kn)?|search|find|temukan|temuin)\b/i;
const SEARCH_STRIP = /\b(?:cari(?:in|kan|kn)?|search|find|temukan|temuin|repo(?:s|sitory|sitori)?|tolong|dong|donk|deh|nih|yang|untuk|buat)\b/gi;

const idNum = (v) => new Intl.NumberFormat("id-ID").format(Number(v) || 0);

function vsYesterday(today, yesterday) {
  if (!today && !yesterday) return "";
  if (!yesterday) return ", naik dari 0 kemarin";
  const pct = Math.round(((today - yesterday) / yesterday) * 100);
  if (pct === 0) return ", sama seperti kemarin";
  return `, ${pct > 0 ? "naik" : "turun"} ${Math.abs(pct)}% dari kemarin (${idNum(yesterday)})`;
}

function buildOwnerAnswer(kind, s, repos) {
  const NO_SQL =
    "Belum ada data: fungsi SQL statistik belum terpasang. Jalankan file supabase-owner-stats.sql di Supabase SQL Editor, lalu tanya lagi.";
  if (!s) return "Belum ada data statistik yang bisa dibaca saat ini.";

  if (kind === "performance") {
    if (!s.ready) return NO_SQL;
    const t = s.today;
    const y = s.yesterday;
    const lines = [
      "Performa website hari ini:",
      "",
      `1. Pengunjung unik: ${idNum(t.visitors)}${vsYesterday(t.visitors, y.visitors)}`,
      `2. Page view: ${idNum(t.page_views)}`,
      `3. Klik ke GitHub: ${idNum(t.github_clicks)}${vsYesterday(t.github_clicks, y.github_clicks)}`,
      `4. git clone disalin: ${idNum(t.clones)}`,
      `5. Brankas dibuat: ${s.vaults.available ? idNum(t.vaults) : "belum terbaca"}`,
      "",
      `Total repo di vault: ${idNum(repos.length)}.`
    ];
    if (!t.visitors && !t.page_views && !t.github_clicks) lines.push("Belum ada aktivitas tercatat hari ini.");
    return lines.join("\n");
  }

  if (kind === "searched") {
    if (!s.ready) return NO_SQL;
    if (!s.noResults.length) {
      return "Belum ada data pencarian tanpa hasil. Pencatatan baru dimulai, jadi daftarnya muncul setelah ada pengunjung yang mencari sesuatu yang belum ada di vault.";
    }
    const lines = ["Pencarian yang belum ada hasilnya di vault (30 hari terakhir):", ""];
    s.noResults.slice(0, 5).forEach((q, i) => lines.push(`${i + 1}. ${q.query} (${idNum(q.count)}x)`));
    lines.push("", "Ini bisa jadi bahan untuk repo yang perlu ditambahkan.");
    return lines.join("\n");
  }

  if (kind === "popular") {
    if (s.popular.length) {
      const lines = ["Repo paling sering diklik ke GitHub (7 hari terakhir):", ""];
      s.popular.slice(0, 5).forEach((p, i) => lines.push(`${i + 1}. ${p.name} (${idNum(p.clicks)} klik)`));
      return lines.join("\n");
    }
    const byClone = [...repos]
      .filter((r) => Number(r.clone_count) > 0)
      .sort((a, b) => Number(b.clone_count) - Number(a.clone_count))
      .slice(0, 5);
    if (!byClone.length) return "Belum ada data klik atau clone. Pencatatan klik ke GitHub baru dimulai.";
    const lines = ["Belum ada data klik 7 hari terakhir. Berdasarkan total clone sejauh ini:", ""];
    byClone.forEach((r, i) => lines.push(`${i + 1}. ${r.owner}/${r.name} (${idNum(r.clone_count)} clone)`));
    return lines.join("\n");
  }

  if (kind === "visitors") {
    if (!s.ready) return NO_SQL;
    const week = s.series.reduce((n, d) => n + d.visitors, 0);
    const lines = [
      "Statistik pengunjung:",
      "",
      `1. Hari ini: ${idNum(s.today.visitors)} pengunjung unik${vsYesterday(s.today.visitors, s.yesterday.visitors)}`,
      `2. 7 hari terakhir: ${idNum(week)} kunjungan harian`,
      `3. Total semua waktu: ${idNum(s.totals.visitors)} pengunjung unik`
    ];
    if (s.sources.length) {
      const total = s.sources.reduce((n, x) => n + x.count, 0);
      const top = s.sources
        .slice(0, 3)
        .map((x) => `${x.source} ${Math.round((x.count / total) * 100)}%`)
        .join(", ");
      lines.push("", `Sumber terbanyak (7 hari): ${top}.`);
    } else {
      lines.push("", "Data sumber pengunjung belum ada, pencatatan baru dimulai.");
    }
    return lines.join("\n");
  }

  return "Belum ada data.";
}

export function initTrelonsAgent(getReposCallback, locateRepoCallback, options = {}) {
  const view = document.getElementById("trelonsView");
  const form = document.getElementById("trelonsForm");
  const input = document.getElementById("trelonsInput");
  const sendBtn = document.getElementById("trelonsSendBtn");
  const chatBox = document.getElementById("trelonsChatBox");
  const chipsEl = document.getElementById("trelonsChips");
  const chatHistory = [];
  let busy = false;
  let started = false; // sudah ada pesan user -> chip diringkas jadi satu baris

  if (!view || !form || !input || !chatBox || !chipsEl) {
    return { refreshChips() {}, focusInput() {} };
  }

  // Ringkasan katalog repo untuk server: dipotong sama seperti di server (110 & 80 karakter) dan
  // dibuat ulang hanya saat daftar repo berganti, bukan di setiap pesan.
  let contextSource = null;
  let contextCache = [];
  const clip = (s, n) => String(s || "").slice(0, n);
  function getReposContext(allRepos) {
    if (allRepos !== contextSource) {
      contextSource = allRepos;
      contextCache = allRepos.map((r) => ({
        id: r.id,
        name: r.name,
        owner: r.owner,
        category: r.category,
        language: r.language,
        stars: r.stars,
        description: clip(r.description, 110),
        notes: clip(r.notes, 80)
      }));
    }
    return contextCache;
  }

  /* ---------- Chip template (beda untuk owner & tamu/user biasa) ---------- */
  function renderChips() {
    const owner = options.isOwner ? options.isOwner() : false;
    const role = owner ? "owner" : "guest";
    if (chipsEl.dataset.role === role && chipsEl.children.length > 0) return;
    chipsEl.dataset.role = role;
    chipsEl.innerHTML = "";
    (owner ? OWNER_CHIPS : GUEST_CHIPS).forEach((c) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tv-chip";
      btn.dataset.prompt = c.prompt;
      if (c.stat) btn.dataset.stat = c.stat;
      btn.innerHTML =
        `<span class="tv-chip-ico">${ICONS[c.icon]}</span>` +
        `<span class="tv-chip-text">${escapeHtml(c.label)}</span>` +
        `<span class="tv-chip-arrow">${ICONS.arrow}</span>`;
      chipsEl.appendChild(btn);
    });
  }

  // Klik chip = langsung kirim pertanyaannya ke Trelons
  chipsEl.addEventListener("click", (e) => {
    const chip = e.target.closest(".tv-chip");
    if (!chip || busy) return;
    // Chip owner: jawab langsung dari statistik (tanpa memakai jatah AI)
    if (chip.dataset.stat && options.getOwnerStats && options.isOwner?.()) {
      sendOwnerStat(chip.dataset.prompt, chip.dataset.stat);
      return;
    }
    send(chip.dataset.prompt);
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    send(input.value);
  });

  async function sendOwnerStat(prompt, kind) {
    busy = true;
    input.disabled = true;
    if (sendBtn) sendBtn.disabled = true;
    chipsEl.classList.add("is-busy");
    if (!started) {
      started = true;
      chipsEl.classList.add("is-compact");
    }

    appendMessage("user", prompt);
    const loadingId = appendLoading("Trelons membaca statistik...");
    let reply;
    try {
      reply = buildOwnerAnswer(kind, await options.getOwnerStats(), getReposCallback());
    } catch {
      reply = "Belum ada data statistik yang bisa dibaca saat ini.";
    }
    removeLoading(loadingId);
    chatHistory.push({ role: "user", content: prompt });
    chatHistory.push({ role: "assistant", content: reply });
    appendMessage("agent", reply);

    busy = false;
    input.disabled = false;
    if (sendBtn) sendBtn.disabled = false;
    chipsEl.classList.remove("is-busy");
  }

  async function send(rawText) {
    const text = String(rawText || "").trim();
    if (!text || busy) return;

    const refocus = document.activeElement === input;
    busy = true;
    input.disabled = true;
    if (sendBtn) sendBtn.disabled = true;
    chipsEl.classList.add("is-busy");

    if (!started) {
      started = true;
      chipsEl.classList.add("is-compact");
    }

    appendMessage("user", text);
    input.value = "";

    const loadingId = appendLoading();
    const allRepos = getReposCallback();

    // Kirim ringkasan data repo agar hemat token & cepat
    const reposContext = getReposContext(allRepos);

    try {
      // Kirim token sesi untuk semua user yang login (agar dapat jatah 20 pesan & verifikasi owner)
      const owner = options.isOwner ? options.isOwner() : false;
      const accessToken = options.getAccessToken ? await options.getAccessToken() : null;
      if (owner && !accessToken) {
        appendMessage("agent", "⚠️ Sesi login owner nggak terbaca, jadi fitur tambah repo belum aktif. Coba Sign Out lalu Sign In lagi.");
      }

      const res = await fetch("/api/trelons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userMessage: text,
          reposContext,
          chatHistory: chatHistory.slice(-6).map((m) => ({ role: m.role, content: clip(m.content, 350) })),
          accessToken
        })
      });

      const data = await res.json();
      removeLoading(loadingId);

      if (!res.ok) {
        appendMessage("agent", `⚠️ ${data.error || "Terjadi gangguan pada Trelons."}`);
        return;
      }

      options.onChat?.(); // chat berhasil: dihitung untuk pemakaian harian di Owner Console

      if (data.owner_issue && owner) {
        appendMessage("agent", `⚠️ ${data.owner_issue}`);
      }

      // Owner minta tambah repo dari GitHub
      if (data.add_repos) {
        const summary = await handleAddRepos(data);
        chatHistory.push({ role: "user", content: text });
        chatHistory.push({ role: "assistant", content: summary || data.reply });
        return;
      }

      chatHistory.push({ role: "user", content: text });
      chatHistory.push({ role: "assistant", content: data.reply });

      // Pertahankan urutan dari server (hasil pencarian sudah diurutkan: nama persis dulu, lalu bintang terbanyak)
      const byId = new Map(allRepos.map((r) => [Number(r.id), r]));
      const matchedRepos = (data.recommended_ids || []).map((id) => byId.get(Number(id))).filter(Boolean);
      appendMessage("agent", data.reply, matchedRepos);

      // Pesan bernada "cari" tapi tidak ada repo yang cocok -> catat sebagai pencarian tanpa hasil
      if (matchedRepos.length === 0 && SEARCH_INTENT.test(text) && options.onNoResult) {
        const q = text.replace(SEARCH_STRIP, " ").replace(/\s+/g, " ").trim();
        if (q) options.onNoResult(q);
      }
    } catch (err) {
      removeLoading(loadingId);
      appendMessage("agent", "⚠️ Koneksi ke Trelons terputus. Pastikan sudah deploy di Vercel.");
    } finally {
      busy = false;
      input.disabled = false;
      if (sendBtn) sendBtn.disabled = false;
      chipsEl.classList.remove("is-busy");
      if (refocus) input.focus({ preventScroll: true });
    }
  }

  // Simpan kandidat dari GitHub ke vault lewat db.addRepo (sama seperti form Add Repo).
  // Mengembalikan teks ringkasan buat riwayat chat.
  async function handleAddRepos(data) {
    const { candidates = [], note = "" } = data.add_repos;
    appendMessage("agent", data.reply);

    if (candidates.length === 0) {
      const msg = "Nggak ada repo baru yang cocok dengan permintaan itu, atau semuanya sudah ada di vault." + (note ? " " + note : "");
      appendMessage("agent", msg);
      return msg;
    }
    if (!options.addRepo) {
      const msg = "⚠️ Fitur simpan repo belum disambungkan di app.js.";
      appendMessage("agent", msg);
      return msg;
    }

    const progressId = appendLoading(`Menambahkan ${candidates.length} repo ke vault...`);
    const added = [];
    const failed = [];

    for (const c of candidates) {
      try {
        await options.addRepo(c);
        added.push(c);
      } catch (err) {
        failed.push({ repo: c, message: err && err.message ? err.message : "gagal menyimpan" });
      }
    }

    try {
      if (options.refresh) await options.refresh();
    } catch (err) {
      console.error(err);
    }
    removeLoading(progressId);

    // Cocokkan repo yang baru masuk (sudah punya id dari database) lewat URL
    const norm = (u) => String(u || "").toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "");
    const byUrl = new Map(getReposCallback().map((r) => [norm(r.url), r]));
    const matched = added.map((c) => byUrl.get(norm(c.url))).filter(Boolean);

    if (added.length === 0) {
      const msg = `⚠️ Semua ${failed.length} repo gagal disimpan: ${failed[0].message}`;
      appendMessage("agent", msg);
      return msg;
    }

    let summary = `Perintah selesai. ${added.length} repo baru sudah masuk ke vault:`;
    if (failed.length > 0) {
      summary += ` (${failed.length} gagal disimpan: ${failed[0].message})`;
    }
    appendMessage("agent", summary, matched);
    if (note) appendMessage("agent", note);

    const names = added.map((c) => `${c.owner}/${c.name}`).join(", ");
    return `${summary} ${names}`;
  }

  // Rapikan jawaban AI: paragraf terpisah, poin bernomor (1. 2. 3. / 1) 2) 3)) satu per baris rata kiri.
  function formatAgentReply(rawText) {
    let text = String(rawText || "").replace(/\r/g, "").replace(/\*\*/g, "").replace(/(^|\n)\s*#+\s*/g, "$1");

    // Daftar bernomor yang nyambung dalam satu baris ("... 1) a 2) b 3) c") dipecah per poin
    if (/(^|[\s:;])1[.)]\s+\S/.test(text) && /\s2[.)]\s+\S/.test(text)) {
      text = text.replace(/\s+(\d{1,2})[.)]\s+(?=\S)/g, "\n$1. ").replace(/^(\d{1,2})[.)]\s+/, "$1. ");
    }

    const lines = text.split("\n").map((l) => l.trim());
    const html = [];
    let list = [];
    const flushList = () => {
      if (!list.length) return;
      html.push(`<ol class="tv-list">${list.join("")}</ol>`);
      list = [];
    };

    lines.forEach((line) => {
      const m = /^(\d{1,2})[.)]\s+(.*)$/.exec(line);
      const b = !m && /^[-•]\s+(.*)$/.exec(line);
      if (m) {
        list.push(`<li class="tv-li"><span class="tv-li-n">${m[1]}.</span><span class="tv-li-t">${escapeHtml(m[2])}</span></li>`);
      } else if (b) {
        list.push(`<li class="tv-li"><span class="tv-li-n">•</span><span class="tv-li-t">${escapeHtml(b[1])}</span></li>`);
      } else {
        flushList();
        html.push(line ? `<p class="tv-p">${escapeHtml(line.replace(/\*/g, ""))}</p>` : "");
      }
    });
    flushList();

    return html.filter(Boolean).join("") || escapeHtml(text);
  }

  const AVATAR = `<img class="tv-avatar" src="img/trelons-logo.png" alt="" width="36" height="36" decoding="async" />`;

  function scrollToEnd() {
    // Hanya area chat yang scroll; navbar & kolom input tetap di tempatnya
    requestAnimationFrame(() => {
      chatBox.scrollTo({ top: chatBox.scrollHeight, behavior: "smooth" });
    });
  }

  function appendMessage(sender, text, repos = []) {
    const msgDiv = document.createElement("div");
    msgDiv.className = `tv-msg ${sender}`;

    const body = document.createElement("div");
    body.className = "tv-body";

    const bubble = document.createElement("div");
    bubble.className = "tv-bubble";
    if (sender === "agent") {
      bubble.innerHTML = formatAgentReply(text);
    } else {
      bubble.textContent = text;
    }
    body.appendChild(bubble);

    if (repos.length > 0) {
      const cardsWrap = document.createElement("div");
      cardsWrap.className = "tv-recs";

      repos.forEach((repo) => {
        const desc = clip(String(repo.description || "").replace(/\s+/g, " ").trim(), 140);
        const item = document.createElement("div");
        item.className = "tv-rec";
        item.innerHTML = `
          <div class="tv-rec-main">
            <strong class="tv-rec-name">${escapeHtml(repo.owner)}/${escapeHtml(repo.name)}</strong>
            ${desc ? `<p class="tv-rec-desc">${escapeHtml(desc)}</p>` : ""}
            <span class="tv-rec-meta"><span class="tv-rec-star">★ ${escapeHtml(repo.stars || "0")}</span> · ${escapeHtml(repo.category)} · ${escapeHtml(repo.language || "Code")}</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm tv-rec-btn">Lihat Repo</button>
        `;

        item.querySelector("button").addEventListener("click", () => {
          if (locateRepoCallback) locateRepoCallback(repo.id);
        });

        cardsWrap.appendChild(item);
      });

      body.appendChild(cardsWrap);
    }

    if (sender === "agent") msgDiv.insertAdjacentHTML("afterbegin", AVATAR);
    msgDiv.appendChild(body);
    chatBox.appendChild(msgDiv);
    scrollToEnd();
  }

  function appendLoading(text = "Trelons sedang memindai brankas...") {
    const id = "loading_" + Date.now();
    const div = document.createElement("div");
    div.id = id;
    div.className = "tv-msg agent";
    div.innerHTML = `${AVATAR}<div class="tv-body"><div class="tv-bubble typing">${escapeHtml(text)}</div></div>`;
    chatBox.appendChild(div);
    scrollToEnd();
    return id;
  }

  function removeLoading(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  renderChips();

  return {
    // Dipanggil app.js saat halaman dibuka / saat login-logout berganti (chip ikut berganti sesuai role)
    refreshChips: renderChips,
    focusInput: () => input.focus({ preventScroll: true })
  };
}
