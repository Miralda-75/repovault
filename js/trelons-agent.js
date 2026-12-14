// options (opsional, untuk mode Owner "tambah repo dari GitHub" & verifikasi login user):
//   isOwner()         -> true kalau yang login adalah owner
//   getAccessToken()  -> token sesi Supabase user yang login (diverifikasi di server)
//   addRepo(payload)  -> simpan 1 repo ke Supabase (db.addRepo)
//   refresh()         -> muat ulang daftar repo setelah selesai menambah
export function initTrelonsAgent(getReposCallback, locateRepoCallback, options = {}) {
  const openBtn = document.getElementById("trelonsNavBtn");
  const closeBtn = document.getElementById("closeTrelonsBtn");
  const modal = document.getElementById("trelonsModal");
  const form = document.getElementById("trelonsForm");
  const input = document.getElementById("trelonsInput");
  const chatBox = document.getElementById("trelonsChatBox");
  const chatHistory = [];
  let busy = false;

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
        description: clip(r.description, 110),
        notes: clip(r.notes, 80)
      }));
    }
    return contextCache;
  }

  if (!openBtn || !modal) return;

  openBtn.addEventListener("click", () => {
    modal.classList.remove("hidden");
    input.focus();
  });

  closeBtn.addEventListener("click", () => {
    modal.classList.add("hidden");
  });

  // Quick prompt chips
  document.querySelectorAll(".trelons-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      input.value = chip.dataset.prompt;
      form.dispatchEvent(new Event("submit"));
    });
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return;

    busy = true;
    input.disabled = true;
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

      const matchedRepos = allRepos.filter((r) => (data.recommended_ids || []).includes(r.id));
      appendMessage("agent", data.reply, matchedRepos, locateRepoCallback, closeModal);
    } catch (err) {
      removeLoading(loadingId);
      appendMessage("agent", "⚠️ Koneksi ke Trelons terputus. Pastikan sudah deploy di Vercel.");
    } finally {
      busy = false;
      input.disabled = false;
      input.focus();
    }
  });

  const closeModal = () => modal.classList.add("hidden");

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
    appendMessage("agent", summary, matched, locateRepoCallback, closeModal);
    if (note) appendMessage("agent", note);

    const names = added.map((c) => `${c.owner}/${c.name}`).join(", ");
    return `${summary} ${names}`;
  }

  function formatAgentReply(rawText) {
    let safe = escapeHtml(rawText || "");
    safe = safe.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    safe = safe.replace(/\*/g, "");
    safe = safe.replace(/([:.])\s+(\d+\.\s)/g, "$1\n\n$2");

    const paragraphs = safe
      .split(/\n{2,}/)
      .map((p) => p.trim().replace(/\n/g, "<br>"))
      .filter(Boolean);

    if (paragraphs.length <= 1) {
      return safe.replace(/\n/g, "<br>");
    }

    return paragraphs
      .map((p, idx) => `<p style="margin: ${idx === 0 ? "0" : "0.65rem 0 0"};">${p}</p>`)
      .join("");
  }

  function appendMessage(sender, text, repos = [], onLocate = null, onCloseModal = null) {
    const msgDiv = document.createElement("div");
    msgDiv.className = `trelons-msg ${sender}`;

    const bubble = document.createElement("div");
    bubble.className = "trelons-bubble";
    if (sender === "agent") {
      bubble.innerHTML = formatAgentReply(text);
    } else {
      bubble.textContent = text;
    }
    msgDiv.appendChild(bubble);

    if (repos.length > 0) {
      const cardsWrap = document.createElement("div");
      cardsWrap.className = "trelons-rec-list";

      repos.forEach((repo) => {
        const item = document.createElement("div");
        item.className = "trelons-rec-card";
        item.innerHTML = `
          <div style="min-width: 0; flex: 1;">
            <strong style="display: block; word-break: break-word;">${escapeHtml(repo.owner)}/${escapeHtml(repo.name)}</strong>
            <span class="trelons-rec-meta">${escapeHtml(repo.category)} • ${escapeHtml(repo.language)}</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm trelons-go-btn" style="flex-shrink: 0; padding: 6px 12px; font-size: 12px; width: auto; min-width: unset;">Go</button>
        `;

        item.querySelector("button").addEventListener("click", () => {
          if (onCloseModal) onCloseModal();
          if (onLocate) onLocate(repo.id);
        });

        cardsWrap.appendChild(item);
      });

      msgDiv.appendChild(cardsWrap);
    }

    chatBox.appendChild(msgDiv);
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  function appendLoading(text = "Trelons sedang memindai brankas...") {
    const id = "loading_" + Date.now();
    const div = document.createElement("div");
    div.id = id;
    div.className = "trelons-msg agent";
    div.innerHTML = `<div class="trelons-bubble typing">${escapeHtml(text)}</div>`;
    chatBox.appendChild(div);
    chatBox.scrollTop = chatBox.scrollHeight;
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
}
