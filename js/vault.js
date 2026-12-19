// Modul Brankas Pribadi & Tampilan Brankas Bersama — RepoVault
import { db } from "./supabase-client.js";
import { safeGithubUrl, buildGitCloneCmd } from "./security.js";

const MAX_VAULTS = 3;
const MAX_ITEMS = 10;

async function copyText(text, showToast) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast?.("Tersalin");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast?.("Tersalin");
    } catch {
      showToast?.("Gagal menyalin teks", true);
    } finally {
      document.body.removeChild(ta);
    }
  }
}

function getShareUrl(slug) {
  return `${window.location.origin}/?b=${encodeURIComponent(slug)}`;
}

const SVG_PLUS = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;
const SVG_TRASH = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>`;
const SVG_SHARE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.59 13.51l6.83 3.98M15.41 6.51l-6.82 3.98"/></svg>`;

export function initVaults({
  getRepos = () => [],
  getRole = () => "guest",
  openAuth = () => {},
  showToast = () => {},
  escapeHtml = (s) => String(s ?? ""),
  onExitShared = () => {}
} = {}) {
  const modal = document.getElementById("vaultsModal");
  const body = document.getElementById("vaultsModalBody");
  const titleEl = document.getElementById("vaultsModalTitle");
  const closeBtn = document.getElementById("closeVaultsModalBtn");

  const pickerModal = document.getElementById("vaultPickerModal");
  const pickerList = document.getElementById("vaultPickerList");
  const pickerSearch = document.getElementById("vaultPickerSearch");
  const pickerCount = document.getElementById("vaultPickerCount");
  const pickerSaveBtn = document.getElementById("vaultPickerSaveBtn");
  const closePickerBtn = document.getElementById("closeVaultPickerBtn");

  const sharedSection = document.getElementById("sharedVaultView");
  const mainSection = document.getElementById("vaultMainView");
  const adminSection = document.getElementById("adminDashboardView");

  let currentVault = null;
  let currentItems = [];
  let myVaults = [];
  let selectedRepoIds = new Set();

  function openModal() {
    if (!modal) return;
    modal.classList.remove("hidden");
    document.body.classList.add("vault-open"); // kunci scroll halaman di belakang
    renderList();
  }

  function closeModal() {
    modal?.classList.add("hidden");
    document.body.classList.remove("vault-open");
    currentVault = null;
  }

  function closePicker() {
    pickerModal?.classList.add("hidden");
    selectedRepoIds.clear();
  }

  async function shareVault(vault) {
    const url = getShareUrl(vault.slug);
    if (navigator.share) {
      try {
        await navigator.share({ title: `Brankas RepoVault: ${vault.name}`, url });
        return;
      } catch (err) {
        if (err?.name === "AbortError") return;
      }
    }
    await copyText(url, showToast);
  }

  async function renderList() {
    if (!body || !titleEl) return;
    titleEl.textContent = "Brankas Pribadi";

    if (getRole() === "guest") {
      body.innerHTML = `
        <div class="vault-empty-auth">
          <p>Sign In untuk membuat hingga 3 brankas pribadi berisi koleksi repo pilihanmu dan membagikannya lewat satu link.</p>
          <button type="button" class="btn btn-primary" data-vault-action="signin">Sign In Sekarang</button>
        </div>
      `;
      return;
    }

    body.innerHTML = `<div class="loading-state">Memuat brankas...</div>`;
    try {
      myVaults = await db.getMyVaults();
    } catch (err) {
      body.innerHTML = `<div class="empty-state">${escapeHtml(err.message || "Gagal memuat brankas.")}</div>`;
      return;
    }

    const slotsLeft = MAX_VAULTS - myVaults.length;
    const cardsHtml = myVaults
      .map(
        (v) => `
        <div class="vault-slot-card">
          <div class="vault-slot-info">
            <strong class="vault-slot-name">${escapeHtml(v.name)}</strong>
            <span class="vault-slot-meta">${v.item_count}/${MAX_ITEMS} repo</span>
          </div>
          <div class="vault-slot-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-vault-action="open" data-id="${escapeHtml(v.id)}">Buka</button>
            <button type="button" class="icon-btn" title="Bagikan link" aria-label="Bagikan ${escapeHtml(v.name)}" data-vault-action="share" data-id="${escapeHtml(v.id)}">${SVG_SHARE}</button>
            <button type="button" class="icon-btn danger" title="Hapus brankas" aria-label="Hapus ${escapeHtml(v.name)}" data-vault-action="delete" data-id="${escapeHtml(v.id)}">${SVG_TRASH}</button>
          </div>
        </div>
      `
      )
      .join("");

    const addBoxHtml =
      slotsLeft > 0
        ? `
        <button type="button" class="vault-add-box" data-vault-action="new-form" aria-label="Buat brankas baru">
          ${SVG_PLUS}
          <span>${myVaults.length === 0 ? "Buat brankas pertama" : `Buat brankas baru (${myVaults.length}/${MAX_VAULTS})`}</span>
        </button>
      `
        : `
        <button type="button" class="vault-add-box" disabled aria-disabled="true">
          ${SVG_PLUS}
          <span>Slot penuh (${MAX_VAULTS}/${MAX_VAULTS})</span>
        </button>
      `;

    body.innerHTML = `<div class="vault-list">${cardsHtml}${addBoxHtml}</div>`;
  }

  function renderCreateForm() {
    if (!body || !titleEl) return;
    titleEl.textContent = "Buat Brankas Baru";
    body.innerHTML = `
      <form id="vaultCreateForm" class="vault-create-form">
        <div class="form-group">
          <label for="vaultNameInput">Nama Brankas (1–40 karakter)</label>
          <input type="text" id="vaultNameInput" maxlength="40" placeholder="Misal: Starter Kit Frontend" required />
        </div>
        <div class="vault-form-actions">
          <button type="button" class="btn btn-ghost" data-vault-action="back">Batal</button>
          <button type="submit" class="btn btn-primary">Buat</button>
        </div>
      </form>
    `;
    document.getElementById("vaultNameInput")?.focus();
  }

  async function openDetail(vault) {
    if (!body || !titleEl) return;
    currentVault = vault;
    titleEl.textContent = vault.name;
    body.innerHTML = `<div class="loading-state">Memuat isi brankas...</div>`;

    try {
      currentItems = await db.getVaultItems(vault.id);
    } catch (err) {
      body.innerHTML = `<div class="empty-state">${escapeHtml(err.message || "Gagal memuat isi brankas.")}</div>`;
      return;
    }

    const reposMap = new Map(getRepos().map((r) => [String(r.id), r]));
    const itemsHtml = currentItems.length
      ? currentItems
          .map((item) => {
            const repo = reposMap.get(String(item.repo_id));
            if (!repo) {
              return `
                <div class="vault-item-row">
                  <div><strong>Repo #${escapeHtml(item.repo_id)}</strong><span class="vault-slot-meta">Tidak ditemukan di katalog</span></div>
                  <button type="button" class="icon-btn danger" aria-label="Hapus item" data-vault-action="remove-item" data-item-id="${escapeHtml(item.id)}">${SVG_TRASH}</button>
                </div>
              `;
            }
            const safeUrl = safeGithubUrl(repo.url);
            return `
              <div class="vault-item-row">
                <div class="vault-item-info">
                  ${
                    safeUrl
                      ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="vault-item-name">${escapeHtml(repo.name)}</a>`
                      : `<span class="vault-item-name">${escapeHtml(repo.name)}</span>`
                  }
                  <span class="vault-slot-meta">${escapeHtml(repo.owner)} · ${escapeHtml(repo.language || "—")}</span>
                </div>
                <button type="button" class="icon-btn danger" title="Hapus dari brankas" aria-label="Hapus ${escapeHtml(repo.name)}" data-vault-action="remove-item" data-item-id="${escapeHtml(item.id)}">${SVG_TRASH}</button>
              </div>
            `;
          })
          .join("")
      : `<div class="empty-state" style="padding:1.5rem 0;">Belum ada repo di brankas ini.</div>`;

    const full = currentItems.length >= MAX_ITEMS;
    body.innerHTML = `
      <div class="vault-detail-bar">
        <button type="button" class="btn btn-ghost btn-sm" data-vault-action="back">← Daftar</button>
        <span class="repo-count">${currentItems.length}/${MAX_ITEMS} repo</span>
      </div>
      <div class="vault-detail-actions">
        <button type="button" class="btn btn-primary btn-sm" data-vault-action="open-picker" ${full ? "disabled" : ""}>${full ? "Penuh (10/10)" : "+ Tambah repo"}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-vault-action="share-current">Bagikan</button>
        <button type="button" class="btn btn-ghost btn-sm vault-btn-danger" data-vault-action="delete-current">Hapus brankas</button>
      </div>
      <div class="vault-items-list">${itemsHtml}</div>
    `;
  }

  function renderPickerList() {
    if (!pickerList || !pickerCount || !pickerSaveBtn || !currentVault) return;
    const existingIds = new Set(currentItems.map((i) => String(i.repo_id)));
    const remaining = Math.max(0, MAX_ITEMS - currentItems.length);
    const q = (pickerSearch?.value || "").trim().toLowerCase();

    const filtered = getRepos().filter((r) => {
      if (existingIds.has(String(r.id))) return false;
      if (!q) return true;
      return `${r.name} ${r.owner} ${r.language || ""} ${r.category || ""}`.toLowerCase().includes(q);
    });

    pickerCount.textContent = `Dipilih ${selectedRepoIds.size}/${remaining} slot tersisa`;
    pickerSaveBtn.disabled = selectedRepoIds.size === 0;

    const shown = filtered.slice(0, 60);
    if (!shown.length) {
      pickerList.innerHTML = `<div class="empty-state" style="padding:1.25rem 0;">Tidak ada repo yang cocok.</div>`;
      return;
    }

    pickerList.innerHTML = shown
      .map((r) => {
        const rid = String(r.id);
        const checked = selectedRepoIds.has(rid);
        const disabled = !checked && selectedRepoIds.size >= remaining;
        return `
          <label class="vault-picker-row ${disabled ? "is-disabled" : ""}">
            <input type="checkbox" data-picker-id="${escapeHtml(rid)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""} />
            <div class="vault-item-info">
              <strong class="vault-item-name">${escapeHtml(r.name)}</strong>
              <span class="vault-slot-meta">${escapeHtml(r.owner)} · ${escapeHtml(r.language || "—")} · ${escapeHtml(r.stars || "0")}</span>
            </div>
          </label>
        `;
      })
      .join("");
  }

  // Event delegation di dalam modal Brankas
  body?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-vault-action]");
    if (!btn) return;
    const action = btn.getAttribute("data-vault-action");
    const id = btn.getAttribute("data-id");

    if (action === "signin") {
      closeModal();
      openAuth();
    } else if (action === "new-form") {
      renderCreateForm();
    } else if (action === "back") {
      renderList();
    } else if (action === "open") {
      const vault = myVaults.find((v) => String(v.id) === String(id));
      if (vault) openDetail(vault);
    } else if (action === "share") {
      const vault = myVaults.find((v) => String(v.id) === String(id));
      if (vault) await shareVault(vault);
    } else if (action === "share-current") {
      if (currentVault) await shareVault(currentVault);
    } else if (action === "delete" || action === "delete-current") {
      const vault =
        action === "delete-current"
          ? currentVault
          : myVaults.find((v) => String(v.id) === String(id));
      if (!vault) return;
      if (!confirm(`Hapus brankas "${vault.name}"? Link bagikan akan langsung mati.`)) return;
      try {
        await db.deleteVault(vault.id);
        showToast("Brankas dihapus");
        currentVault = null;
        await renderList();
      } catch (err) {
        showToast(err.message || "Gagal menghapus brankas", true);
      }
    } else if (action === "open-picker") {
      selectedRepoIds.clear();
      if (pickerSearch) pickerSearch.value = "";
      renderPickerList();
      pickerModal?.classList.remove("hidden");
    } else if (action === "remove-item") {
      const itemId = Number(btn.getAttribute("data-item-id"));
      if (!Number.isFinite(itemId)) return;
      try {
        await db.removeVaultItem(itemId);
        showToast("Repo dihapus dari brankas");
        if (currentVault) await openDetail(currentVault);
      } catch (err) {
        showToast(err.message || "Gagal menghapus repo", true);
      }
    }
  });

  body?.addEventListener("submit", async (e) => {
    if (e.target.id !== "vaultCreateForm") return;
    e.preventDefault();
    const input = document.getElementById("vaultNameInput");
    const name = (input?.value || "").trim();
    if (name.length < 1 || name.length > 40) {
      showToast("Nama brankas harus 1 sampai 40 karakter.", true);
      return;
    }
    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const created = await db.createVault(name);
      showToast("Brankas berhasil dibuat");
      await openDetail(created);
    } catch (err) {
      showToast(err.message || "Gagal membuat brankas", true);
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  // Event pemilih repo
  pickerSearch?.addEventListener("input", renderPickerList);
  pickerList?.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-picker-id]");
    if (!cb) return;
    const rid = cb.getAttribute("data-picker-id");
    if (cb.checked) selectedRepoIds.add(rid);
    else selectedRepoIds.delete(rid);
    renderPickerList();
  });

  pickerSaveBtn?.addEventListener("click", async () => {
    if (!currentVault || selectedRepoIds.size === 0) return;
    pickerSaveBtn.disabled = true;
    try {
      const ids = Array.from(selectedRepoIds).map((x) => Number(x)).filter(Number.isFinite);
      await db.addVaultItems(currentVault.id, ids);
      showToast(`${ids.length} repo ditambahkan`);
      closePicker();
      await openDetail(currentVault);
    } catch (err) {
      showToast(err.message || "Gagal menambahkan repo", true);
      pickerSaveBtn.disabled = false;
    }
  });

  closeBtn?.addEventListener("click", closeModal);
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  closePickerBtn?.addEventListener("click", closePicker);
  pickerModal?.addEventListener("click", (e) => {
    if (e.target === pickerModal) closePicker();
  });

  // Tampilan Brankas Bersama (?b=<slug>)
  async function openShared(slug) {
    if (!sharedSection) return;
    mainSection?.classList.add("hidden");
    adminSection?.classList.add("hidden");
    sharedSection.classList.remove("hidden");
    sharedSection.innerHTML = `<div class="loading-state">Memuat brankas bersama...</div>`;

    let vault = null;
    try {
      vault = await db.getPublicVault(slug);
    } catch {
      vault = null;
    }

    if (!vault) {
      sharedSection.innerHTML = `
        <div class="shared-vault-empty">
          <h2>Brankas tidak ditemukan atau sudah dihapus</h2>
          <p>Periksa kembali link yang kamu terima atau jelajahi katalog utama RepoVault.</p>
          <button type="button" class="btn btn-primary" data-shared-action="exit">Buka RepoVault</button>
        </div>
      `;
      return;
    }

    const items = Array.isArray(vault.items) ? vault.items : [];
    const allClones = items.map((r) => buildGitCloneCmd(r.url)).filter(Boolean);
    const allUrls = items.map((r) => safeGithubUrl(r.url)).filter(Boolean);

    const cardsHtml = items.length
      ? items
          .map((r) => {
            const safeUrl = safeGithubUrl(r.url);
            const cloneCmd = buildGitCloneCmd(r.url);
            return `
              <article class="repo-card">
                <div class="card-top">
                  <span class="category-pill">${escapeHtml(r.category || "Dev Tools")}</span>
                </div>
                <div>
                  <span class="repo-owner">${escapeHtml(r.owner)}</span>
                  ${
                    safeUrl
                      ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="repo-title">${escapeHtml(r.name)}</a>`
                      : `<span class="repo-title">${escapeHtml(r.name)}</span>`
                  }
                </div>
                <p class="repo-desc">${escapeHtml(r.description || "")}</p>
                <div class="card-footer">
                  <div class="repo-meta">
                    <span class="lang-tag"><span class="dot"></span>${escapeHtml(r.language || "—")}</span>
                    <span>★ ${escapeHtml(r.stars || "0")}</span>
                  </div>
                  ${
                    cloneCmd
                      ? `<button type="button" class="clone-btn" data-shared-action="copy-one" data-url="${escapeHtml(safeUrl)}">git clone</button>`
                      : ""
                  }
                </div>
              </article>
            `;
          })
          .join("")
      : `<div class="empty-state">Brankas ini belum berisi repository.</div>`;

    sharedSection.innerHTML = `
      <header class="shared-vault-header">
        <div>
          <span class="category-pill">Brankas Bersama</span>
          <h1>${escapeHtml(vault.name)}</h1>
          <p class="repo-count">${items.length} repository</p>
        </div>
        <button type="button" class="btn btn-ghost" data-shared-action="exit">Buka RepoVault</button>
      </header>
      <div class="shared-vault-toolbar">
        <button type="button" class="btn btn-primary btn-sm" data-shared-action="copy-all-clone" ${allClones.length ? "" : "disabled"}>Salin semua (git clone)</button>
        <button type="button" class="btn btn-ghost btn-sm" data-shared-action="copy-all-links" ${allUrls.length ? "" : "disabled"}>Salin semua link</button>
      </div>
      <section class="repo-grid">${cardsHtml}</section>
    `;

    sharedSection.onclick = async (e) => {
      const btn = e.target.closest("[data-shared-action]");
      if (!btn) return;
      const act = btn.getAttribute("data-shared-action");
      if (act === "exit") {
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, "", cleanUrl);
        sharedSection.classList.add("hidden");
        mainSection?.classList.remove("hidden");
        onExitShared();
      } else if (act === "copy-one") {
        const cmd = buildGitCloneCmd(btn.getAttribute("data-url") || "");
        if (cmd) await copyText(cmd, showToast);
      } else if (act === "copy-all-clone") {
        await copyText(allClones.join("\n"), showToast);
      } else if (act === "copy-all-links") {
        await copyText(allUrls.join("\n"), showToast);
      }
    };
  }

  return {
    open: openModal,
    refresh() {
      if (modal && !modal.classList.contains("hidden")) {
        renderList();
      }
    },
    openShared
  };
}
