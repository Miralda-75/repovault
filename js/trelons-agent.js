export function initTrelonsAgent(getReposCallback, locateRepoCallback) {
  const openBtn = document.getElementById("trelonsNavBtn");
  const closeBtn = document.getElementById("closeTrelonsBtn");
  const modal = document.getElementById("trelonsModal");
  const form = document.getElementById("trelonsForm");
  const input = document.getElementById("trelonsInput");
  const chatBox = document.getElementById("trelonsChatBox");
  const chatHistory = [];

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
    if (!text) return;

    appendMessage("user", text);
    input.value = "";

    const loadingId = appendLoading();
    const allRepos = getReposCallback();

    // Kirim ringkasan data repo agar hemat token & cepat
    const reposContext = allRepos.map((r) => ({
      id: r.id,
      name: r.name,
      owner: r.owner,
      category: r.category,
      language: r.language,
      description: r.description,
      notes: r.notes
    }));

    try {
      const res = await fetch("/api/trelons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userMessage: text, reposContext, chatHistory })
      });

      const data = await res.json();
      removeLoading(loadingId);

      if (!res.ok) {
        appendMessage("agent", `⚠️ ${data.error || "Terjadi gangguan pada Trelons."}`);
        return;
      }

      chatHistory.push({ role: "user", content: text });
      chatHistory.push({ role: "assistant", content: data.reply });

      const matchedRepos = allRepos.filter((r) => data.recommended_ids.includes(r.id));
      appendMessage("agent", data.reply, matchedRepos, locateRepoCallback, () => {
        modal.classList.add("hidden");
      });
    } catch (err) {
      removeLoading(loadingId);
      appendMessage("agent", "⚠️ Koneksi ke Trelons terputus. Pastikan sudah deploy di Vercel.");
    }
  });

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

  function appendLoading() {
    const id = "loading_" + Date.now();
    const div = document.createElement("div");
    div.id = id;
    div.className = "trelons-msg agent";
    div.innerHTML = `<div class="trelons-bubble typing">Trelons sedang memindai brankas...</div>`;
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
