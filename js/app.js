import { CONFIG } from "./config.js";
import { db } from "./supabase-client.js";
import { fetchGitHubRepoInfo } from "./github-api.js";
import { initTrelonsAgent } from "./trelons-agent.js";
import { initSideMenu } from "./side-menu.js";
import { initVaults } from "./vault.js";
import { escapeHtml, safeGithubUrl, buildGitCloneCmd } from "./security.js";

// Jumlah repo yang ditampilkan sekali muncul (tombol "Lihat lebih" menambah sebanyak ini)
const PAGE_SIZE = 50;

// State Aplikasi
let state = {
  repos: [],
  activeCategory: "All",
  searchQuery: "",
  role: "guest", // 'guest' | 'user' | 'admin'
  userEmail: null,
  userName: null,
  userAvatar: null,
  isAdminView: false,
  isTrelonsView: false,
  editingRepoId: null,
  visibleCount: PAGE_SIZE,
  userBookmarks: JSON.parse(localStorage.getItem("rv_user_bookmarks") || "[]")
};

let searchTimer = null; // penunda pencarian (debounce)
let currentFiltered = []; // hasil filter terakhir, dipakai tombol "Lihat lebih"
let sideMenu = null;
let trelons = null;
let vaults = null;
let sharedModeActive = false;
let pickMode = null; // null, atau { vault, existing:Set, max, selected:Set, saving } saat memilih repo untuk brankas

// Inisialisasi saat halaman dimuat
document.addEventListener("DOMContentLoaded", async () => {
  vaults = initVaults({
    getRepos: () => state.repos,
    getRole: () => state.role,
    openAuth: () => signInWithGoogle(),
    showToast,
    escapeHtml,
    onExitShared: () => {
      sharedModeActive = false;
      loadRepositories();
    },
    onStartPick: (info) => startPickMode(info)
  });

  sideMenu = initSideMenu({
    onHome: () => goHome(),
    onOpenTrelons: () => openTrelons(),
    onOpenVaults: () => {
      // Tamu belum boleh membuka Brankas
      if (state.role === "guest") {
        showToast("Masuk dengan Google dulu untuk memakai Brankas.", true);
        return;
      }
      // Sedang memilih repo: konfirmasi dulu kalau ada pilihan, lalu keluar dari mode pilih
      if (pickMode && !leavePickMode()) return;
      vaults.open();
    },
    onToggleAdmin: () => {
      if (state.role !== "admin") return;
      state.isAdminView = !state.isAdminView;
      toggleAdminDashboard(state.isAdminView);
    },
    onAuth: () => handleAuthAction()
  });

  checkSavedAuth();
  setupEventListeners();
  initPickUI();

  trelons = initTrelonsAgent(
    () => state.repos,
    (repoId) => locateRepoInVault(repoId),
    {
      // Mode Owner: Trelons bisa nambah repo dari GitHub ke vault
      isOwner: () => state.role === "admin",
      getAccessToken: async () => {
        const session = await db.getCurrentSession();
        return session?.access_token || null;
      },
      addRepo: (payload) => db.addRepo(payload),
      refresh: () => loadRepositories()
    }
  );

  // Cek apakah dibuka lewat link Brankas Bersama (?b=<slug>)
  const sharedSlug = new URLSearchParams(window.location.search).get("b");
  if (sharedSlug && /^[a-z0-9]{8,16}$/.test(sharedSlug)) {
    sharedModeActive = true;
    await vaults.openShared(sharedSlug);
  } else {
    await loadRepositories();
  }

  if (!sessionStorage.getItem("rv_session_logged")) {
    sessionStorage.setItem("rv_session_logged", "1");
    await db.logEvent("page_view", "Visited RepoVault");
  }
});

async function checkSavedAuth() {
  // Kalau login Google gagal, Supabase mengembalikan pesan error lewat URL
  const urlParams = new URLSearchParams(window.location.hash.slice(1) || window.location.search);
  const oauthError = urlParams.get("error_description");
  if (oauthError) {
    sessionStorage.removeItem("rv_login_pending");
    showToast("Gagal masuk: " + oauthError, true);
    window.history.replaceState({}, "", window.location.pathname);
  }

  applySession(await db.getCurrentSession());
  db.onAuthChange((event, session) => {
    if (event === "INITIAL_SESSION") return;
    // Ditunda satu tick supaya tidak memanggil Supabase di dalam callback-nya sendiri
    setTimeout(() => applySession(session), 0);
  });
}

function applySession(session) {
  const user = session?.user;
  if (user?.email) {
    const meta = user.user_metadata || {};
    const isOwner = user.email.toLowerCase() === CONFIG.ADMIN_EMAIL.toLowerCase();
    state.role = isOwner ? "admin" : "user";
    state.userEmail = user.email;
    state.userName = meta.full_name || meta.name || user.email.split("@")[0];
    state.userAvatar = meta.avatar_url || meta.picture || null;

    if (sessionStorage.getItem("rv_login_pending")) {
      sessionStorage.removeItem("rv_login_pending");
      showToast(`Berhasil masuk sebagai ${state.userName}`);
      if (isOwner) db.logEvent("admin_login", "Verified Owner Login");
    }
  } else {
    state.role = "guest";
    state.userEmail = null;
    state.userName = null;
    state.userAvatar = null;
    if (state.isAdminView) {
      state.isAdminView = false;
      toggleAdminDashboard(false);
    }
  }
  updateAuthUI();
}

async function signInWithGoogle() {
  try {
    sessionStorage.setItem("rv_login_pending", "1");
    showToast("Mengarahkan ke Google...");
    await db.signInWithGoogle();
  } catch (err) {
    sessionStorage.removeItem("rv_login_pending");
    showToast(err.message || "Gagal membuka login Google.", true);
  }
}

async function handleAuthAction() {
  if (state.role === "guest") {
    await signInWithGoogle();
    return;
  }
  if (pickMode) exitPickMode();
  try {
    await db.signOutUser();
  } catch (err) {
    showToast(err.message || "Gagal keluar.", true);
    return;
  }
  applySession(null);
  showToast("Berhasil keluar");
}

// Menu "Dashboard": kembali ke halaman utama katalog
function goHome() {
  if (pickMode) return;
  if (sharedModeActive) {
    window.location.href = window.location.pathname;
    return;
  }
  if (state.isAdminView || state.isTrelonsView) showView("vault");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Menu "Trelons": buka halaman penuh Trelons AI
async function openTrelons() {
  if (pickMode && !leavePickMode()) return;
  // Dibuka dari tampilan brankas bersama (?b=): keluar dulu supaya katalog repo termuat untuk Trelons
  if (sharedModeActive) {
    window.history.replaceState({}, "", window.location.pathname);
    document.getElementById("sharedVaultView")?.classList.add("hidden");
    sharedModeActive = false;
    await loadRepositories();
  }
  showView("trelons");
  trelons?.refreshChips();
  window.scrollTo({ top: 0 });
  if (window.matchMedia?.("(pointer: fine)").matches) trelons?.focusInput();
}

async function loadRepositories() {
  const grid = document.getElementById("repoGrid");
  grid.innerHTML = `<div class="loading-state"><span class="spinner" aria-hidden="true"></span><span>Memuat brankas dari cloud...</span></div>`;
  ensureLoadMoreWrap().classList.add("hidden");
  try {
    state.repos = await db.getAllRepos();
    renderRepositories();
  } catch (err) {
    console.error(err);
    grid.innerHTML = `<div class="empty-state">Gagal terhubung ke Supabase. Pastikan API Key di <code>js/config.js</code> sudah benar.</div>`;
  }
}

function updateAuthUI() {
  const addRepoBtn = document.getElementById("addRepoBtn");
  const brandTrigger = document.getElementById("brandSecretTrigger");
  const isAdmin = state.role === "admin";

  addRepoBtn.classList.toggle("hidden", !isAdmin);
  brandTrigger.title = isAdmin ? "Klik Logo Brankas untuk buka/tutup Owner Console" : "RepoVault";

  sideMenu?.refresh({
    role: state.role,
    name: state.userName,
    email: state.userEmail,
    avatarUrl: state.userAvatar
  });
  vaults?.refresh();
  trelons?.refreshChips();

  if (state.repos.length && !sharedModeActive) renderRepositories();
}

// Stars disimpan sebagai teks ("78k+", "1.2k+", "950"), ubah ke angka buat diurutkan
function parseStars(value) {
  const s = String(value ?? "").toLowerCase().replace(/[,\s+]/g, "");
  const m = s.match(/^(\d+(?:\.\d+)?)([km])?/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  return Math.round(m[2] === "m" ? n * 1e6 : m[2] === "k" ? n * 1e3 : n);
}

// Teks pencarian tiap repo dihitung sekali lalu disimpan (ikut hilang bersama datanya)
const hayCache = new WeakMap();
function searchHay(repo) {
  let hay = hayCache.get(repo);
  if (hay === undefined) {
    hay = [repo.name, repo.owner, repo.description || "", repo.language || ""].join("\n").toLowerCase();
    hayCache.set(repo, hay);
  }
  return hay;
}

function getFilteredRepos() {
  const q = state.searchQuery;
  const filtered = state.repos.filter((repo) => {
    const matchesSearch = !q || searchHay(repo).includes(q);

    if (state.activeCategory === "All" || state.activeCategory === "Top") return matchesSearch;
    if (state.activeCategory === "Pinned") {
      const isBookmarked = state.role === "admin" ? repo.is_pinned : state.userBookmarks.includes(repo.id);
      return matchesSearch && isBookmarked;
    }
    return matchesSearch && repo.category === state.activeCategory;
  });

  // Kategori Teratas: urut dari star terbanyak ke terendah (berlaku untuk semua role)
  if (state.activeCategory === "Top") {
    return filtered
      .map((repo) => ({ repo, score: parseStars(repo.stars) }))
      .sort((x, y) => y.score - x.score)
      .map((x) => x.repo);
  }
  return filtered;
}

function repoCardHtml(repo) {
  const isPinned = state.role === "admin" ? repo.is_pinned : state.userBookmarks.includes(repo.id);
  const safeUrl = safeGithubUrl(repo.url);
  const repoId = escapeHtml(repo.id);

  // Mode pilih repo untuk brankas
  const picking = Boolean(pickMode);
  const numId = Number(repo.id);
  const locked = picking && pickMode.existing.has(numId);
  const picked = picking && (locked || pickMode.selected.has(numId));
  const noSlot = picking && !picked && pickMode.selected.size >= pickSlots();
  const pickToggleHtml = picking
    ? `<label class="pick-toggle ${locked ? "is-locked" : ""}" title="${locked ? "Sudah di brankas" : "Pilih repo ini"}">
         <input type="checkbox" class="pick-check" data-action="pick" data-id="${repoId}" aria-label="Pilih ${escapeHtml(repo.name)}" ${picked ? "checked" : ""} ${locked || noSlot ? "disabled" : ""}>
         <span class="pick-box" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
       </label>`
    : "";

  return `
      <article class="repo-card${picked ? " is-picked" : ""}${locked ? " is-locked" : ""}" data-id="${repoId}">
        <div class="card-top">
          <span class="category-pill">${escapeHtml(repo.category)}${locked ? ` <span class="pick-locked-note">· sudah di brankas</span>` : ""}</span>
          <div class="card-actions-top">
            ${pickToggleHtml}
            <button type="button" class="icon-btn pin-btn ${isPinned ? "pinned" : ""}" data-action="pin" data-id="${repoId}" title="Pin Repo" aria-label="Pin ${escapeHtml(repo.name)}">★</button>
            ${
              state.role === "admin" && !picking
                ? `<button type="button" class="icon-btn" data-action="edit" data-id="${repoId}" title="Edit" aria-label="Edit ${escapeHtml(repo.name)}">✎</button>
                   <button type="button" class="icon-btn danger" data-action="delete" data-id="${repoId}" title="Hapus" aria-label="Hapus ${escapeHtml(repo.name)}">✕</button>`
                : ""
            }
          </div>
        </div>

        ${
          safeUrl
            ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="repo-title">${escapeHtml(repo.name)}</a>`
            : `<span class="repo-title">${escapeHtml(repo.name)}</span>`
        }

        <p class="repo-desc">${escapeHtml(repo.description || "")}</p>

        ${repo.notes ? `<div class="repo-note"><span>${escapeHtml(repo.notes)}</span></div>` : ""}

        <div class="card-footer">
          <div class="repo-meta">
            <span class="owner-tag"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2.5h6.5A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>${escapeHtml(repo.owner)}</span>
            <i class="meta-sep" aria-hidden="true"></i>
            <span class="lang-tag"><i class="dot"></i>${escapeHtml(repo.language || "Code")}</span>
            <span class="star-tag">★ ${escapeHtml(repo.stars || "0")}</span>
          </div>
          ${
            safeUrl
              ? `<button type="button" class="clone-btn" data-action="clone" data-id="${repoId}">git clone</button>`
              : ""
          }
        </div>
      </article>
    `;
}

// Tombol "Lihat lebih" dibuat lewat JS (tidak perlu ubah index.html), diletakkan tepat di bawah daftar repo
function ensureLoadMoreWrap() {
  let wrap = document.getElementById("loadMoreWrap");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.id = "loadMoreWrap";
    wrap.className = "load-more-wrap hidden";
    wrap.innerHTML = `<button type="button" class="btn btn-ghost">Lihat lebih <span class="load-more-count"></span></button>`;
    wrap.querySelector("button").addEventListener("click", loadMoreRepos);
    document.getElementById("repoGrid").insertAdjacentElement("afterend", wrap);
  }
  return wrap;
}

// Perbarui label jumlah + tombol "Lihat lebih" sesuai isi daftar saat ini
function updateListMeta() {
  const total = currentFiltered.length;
  const shown = Math.min(state.visibleCount, total);
  const remaining = total - shown;

  document.getElementById("repoCountLabel").textContent =
    remaining > 0 ? `Menampilkan ${shown} dari ${total}` : `${total} Repositories`;

  const wrap = ensureLoadMoreWrap();
  wrap.classList.toggle("hidden", remaining <= 0);
  if (remaining > 0) wrap.querySelector(".load-more-count").textContent = `(${remaining} lagi)`;
}

function renderRepositories() {
  const grid = document.getElementById("repoGrid");
  currentFiltered = getFilteredRepos();

  if (currentFiltered.length === 0) {
    grid.innerHTML = `<div class="empty-state">Tidak ada repository yang cocok di kategori ini.</div>`;
    updateListMeta();
    return;
  }

  grid.innerHTML = currentFiltered.slice(0, state.visibleCount).map(repoCardHtml).join("");
  updateListMeta();
}

// Tambah PAGE_SIZE repo berikutnya tanpa menggambar ulang yang sudah tampil
function loadMoreRepos() {
  const from = state.visibleCount;
  state.visibleCount = from + PAGE_SIZE;
  document
    .getElementById("repoGrid")
    .insertAdjacentHTML("beforeend", currentFiltered.slice(from, state.visibleCount).map(repoCardHtml).join(""));
  updateListMeta();
}

async function copyCloneCmd(btn, id) {
  const repo = state.repos.find((r) => r.id === id);
  if (!repo) return;
  const cmd = buildGitCloneCmd(repo.url);
  if (!cmd) return showToast("URL repository tidak valid", true);

  try {
    await navigator.clipboard.writeText(cmd);
  } catch {
    showToast("Gagal menyalin perintah", true);
    return;
  }

  const originalText = btn.textContent;
  btn.textContent = "Copied!";
  btn.classList.add("copied");
  showToast(`Tersalin: ${cmd}`);

  setTimeout(() => {
    btn.textContent = originalText;
    btn.classList.remove("copied");
  }, 1800);

  await db.incrementCloneCount(id);
  await db.logEvent("git_clone", cmd);
  repo.clone_count = (repo.clone_count || 0) + 1;
}

async function togglePin(id) {
  if (state.role === "admin") {
    const repo = state.repos.find((r) => r.id === id);
    if (!repo) return;
    const updated = await db.updateRepo(id, { is_pinned: !repo.is_pinned });
    repo.is_pinned = updated.is_pinned;
    showToast(repo.is_pinned ? "Repo di-pin ke Brankas Utama" : "Pin dilepas");
  } else {
    if (state.userBookmarks.includes(id)) {
      state.userBookmarks = state.userBookmarks.filter((item) => item !== id);
      showToast("Dihapus dari bookmark lokal");
    } else {
      state.userBookmarks.push(id);
      showToast("Disimpan ke bookmark lokal");
    }
    localStorage.setItem("rv_user_bookmarks", JSON.stringify(state.userBookmarks));
  }
  renderRepositories();
}

function openEditModal(id) {
  const repo = state.repos.find((r) => r.id === id);
  if (!repo) return;
  state.editingRepoId = id;
  document.getElementById("repoModalTitle").textContent = "Edit Repository";
  document.getElementById("repoUrlInput").value = repo.url;
  document.getElementById("repoNameInput").value = repo.name;
  document.getElementById("repoOwnerInput").value = repo.owner;
  document.getElementById("repoCategoryInput").value = repo.category;
  document.getElementById("repoLangInput").value = repo.language;
  document.getElementById("repoStarsInput").value = repo.stars;
  document.getElementById("repoDescInput").value = repo.description || "";
  document.getElementById("repoNotesInput").value = repo.notes || "";
  document.getElementById("repoModal").classList.remove("hidden");
}

async function handleDeleteRepo(id) {
  if (!confirm("Hapus repository ini dari brankas secara permanen?")) return;
  try {
    await db.deleteRepo(id);
    state.repos = state.repos.filter((r) => r.id !== id);
    renderRepositories();
    showToast("Repository dihapus dari database");
  } catch (err) {
    showToast("Gagal menghapus: " + err.message, true);
  }
}

function locateRepoInVault(repoId) {
  if (sharedModeActive) {
    window.history.replaceState({}, "", window.location.pathname);
    document.getElementById("sharedVaultView")?.classList.add("hidden");
    document.getElementById("vaultMainView")?.classList.remove("hidden");
    sharedModeActive = false;
  }
  if (state.isAdminView || state.isTrelonsView) showView("vault");
  clearTimeout(searchTimer);
  state.activeCategory = "All";
  state.searchQuery = "";
  document.getElementById("searchInput").value = "";
  document.querySelectorAll(".filter-pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.category === "All");
  });

  // Pastikan repo tujuan ikut tampil walau posisinya di luar halaman pertama
  state.visibleCount = PAGE_SIZE;
  const idx = getFilteredRepos().findIndex((r) => r.id === repoId);
  if (idx >= PAGE_SIZE) state.visibleCount = Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE;

  renderRepositories();
  scrollToRepoCard(repoId);
}

// Scroll presisi ke kartu repo. Kartu di luar layar memakai content-visibility:auto (tinggi perkiraan 300px),
// jadi posisinya bergeser saat kartu-kartu di atasnya ikut dirender. Karena itu posisi diukur ulang & dikoreksi
// beberapa kali sampai kartu benar-benar di tengah layar.
function scrollToRepoCard(repoId) {
  const sel = `.repo-card[data-id="${repoId}"]`;
  const navH = () => document.querySelector(".navbar")?.offsetHeight || 0;
  let tries = 0;
  let pulsed = false;

  const step = () => {
    const card = document.querySelector(sel);
    if (!card) {
      if (tries++ < 15) setTimeout(step, 80);
      return;
    }
    const rect = card.getBoundingClientRect();
    const visibleH = window.innerHeight - navH();
    const wantTop = navH() + Math.max(8, (visibleH - rect.height) / 2);
    const delta = rect.top - wantTop;

    if (Math.abs(delta) > 6 && tries < 12) {
      window.scrollBy({ top: delta, behavior: "auto" });
      tries++;
      requestAnimationFrame(() => setTimeout(step, 60));
      return;
    }
    if (!pulsed) {
      pulsed = true;
      card.classList.add("highlight-pulse");
      setTimeout(() => card.classList.remove("highlight-pulse"), 2600);
    }
  };

  // beri waktu halaman vault tampil & dirender dulu
  requestAnimationFrame(() => setTimeout(step, 60));
}

function setupEventListeners() {
  // Event delegation untuk semua tombol aksi di dalam #repoGrid (tanpa inline onclick)
  document.getElementById("repoGrid").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const id = Number(btn.dataset.id);
    if (!Number.isFinite(id)) return;

    if (action === "pick") {
      togglePick(btn);
    } else if (action === "clone") {
      copyCloneCmd(btn, id);
    } else if (action === "pin") {
      togglePin(id);
    } else if (action === "edit" && state.role === "admin") {
      openEditModal(id);
    } else if (action === "delete" && state.role === "admin") {
      handleDeleteRepo(id);
    }
  });

  // Klik Logo Brankas Kiri Atas -> Masuk/Keluar Admin Panel (jika Owner), atau reload (jika Guest)
  document.getElementById("brandSecretTrigger").addEventListener("click", () => {
    if (state.role === "admin") {
      state.isAdminView = !state.isAdminView;
      toggleAdminDashboard(state.isAdminView);
    } else {
      location.reload();
    }
  });

  // Filter Kategori
  document.querySelectorAll(".filter-pill").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      document.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
      e.target.classList.add("active");
      state.activeCategory = e.target.dataset.category;
      state.visibleCount = PAGE_SIZE;
      renderRepositories();
    });
  });

  // Search Bar + Shortcut '/'
  const searchInput = document.getElementById("searchInput");
  searchInput.addEventListener("input", (e) => {
    const value = e.target.value.toLowerCase().trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.searchQuery = value;
      state.visibleCount = PAGE_SIZE;
      renderRepositories();
    }, 200);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {
      e.preventDefault();
      searchInput.focus();
    }
  });

  // Tombol Buka Modal Add Repo (Floating)
  document.getElementById("addRepoBtn").addEventListener("click", () => {
    state.editingRepoId = null;
    document.getElementById("repoModalTitle").textContent = "Tambah Repository Baru";
    document.getElementById("repoForm").reset();
    document.getElementById("repoModal").classList.remove("hidden");
  });

  // Otomatisasi GitHub API Fetch
  document.getElementById("fetchGithubBtn").addEventListener("click", async () => {
    const url = document.getElementById("repoUrlInput").value;
    if (!url) return showToast("Masukkan URL GitHub dulu!", true);

    const btn = document.getElementById("fetchGithubBtn");
    btn.textContent = "Fetching...";
    btn.disabled = true;

    try {
      const info = await fetchGitHubRepoInfo(url);
      document.getElementById("repoNameInput").value = info.name;
      document.getElementById("repoOwnerInput").value = info.owner;
      document.getElementById("repoLangInput").value = info.language;
      document.getElementById("repoStarsInput").value = info.stars;
      document.getElementById("repoDescInput").value = info.description;
      document.getElementById("repoUrlInput").value = info.url;
      showToast("Data GitHub berhasil ditarik otomatis!");
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.textContent = "Fetch Info";
      btn.disabled = false;
    }
  });

  // Submit Form Add/Edit Repo
  document.getElementById("repoForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawUrl = document.getElementById("repoUrlInput").value.trim();
    const validatedUrl = safeGithubUrl(rawUrl);
    if (!validatedUrl) {
      return showToast("URL harus diawali https://github.com/owner/repo", true);
    }

    const payload = {
      url: validatedUrl,
      name: document.getElementById("repoNameInput").value.trim(),
      owner: document.getElementById("repoOwnerInput").value.trim(),
      category: document.getElementById("repoCategoryInput").value,
      language: document.getElementById("repoLangInput").value.trim() || "Code",
      stars: document.getElementById("repoStarsInput").value.trim() || "0",
      description: document.getElementById("repoDescInput").value.trim(),
      notes: document.getElementById("repoNotesInput").value.trim()
    };

    try {
      if (state.editingRepoId) {
        await db.updateRepo(state.editingRepoId, payload);
        showToast("Repository berhasil diperbarui!");
      } else {
        await db.addRepo(payload);
        showToast("Repository baru disimpan ke brankas!");
      }
      document.getElementById("repoModal").classList.add("hidden");
      await loadRepositories();
    } catch (err) {
      showToast("Gagal menyimpan: " + err.message, true);
    }
  });

  // Tombol Back to Vault di halaman Admin
  document.getElementById("backToVaultBtn").addEventListener("click", () => {
    state.isAdminView = false;
    toggleAdminDashboard(false);
  });

  // Tombol Kembali di halaman Trelons AI
  document.getElementById("trelonsBackBtn")?.addEventListener("click", () => {
    showView("vault");
    window.scrollTo({ top: 0 });
  });

  // Tutup Modal
  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("repoModal").classList.add("hidden");
    });
  });
}

/* ================= MODE PILIH REPO UNTUK BRANKAS ================= */

const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;

// Sisa slot = batas brankas dikurangi repo yang sudah ada di dalamnya
function pickSlots() {
  return pickMode ? Math.max(0, pickMode.max - pickMode.existing.size) : 0;
}

// Bar atas + tombol ceklis kanan bawah dibuat lewat JS (tanpa ubah index.html)
function initPickUI() {
  const bar = document.createElement("div");
  bar.id = "pickBar";
  bar.className = "pick-bar hidden";
  bar.innerHTML = `
    <div class="pick-bar-info">
      <span class="pick-bar-label">Menambah ke</span>
      <strong id="pickBarName"></strong>
    </div>
    <span id="pickBarCount" class="repo-count"></span>
    <button type="button" id="pickCancelBtn" class="btn btn-ghost btn-sm">Batal</button>
  `;
  document.querySelector(".navbar")?.insertAdjacentElement("afterend", bar);

  const fab = document.createElement("button");
  fab.type = "button";
  fab.id = "pickFab";
  fab.className = "pick-fab hidden";
  fab.innerHTML = `${CHECK_SVG}<span id="pickFabCount">0</span>`;
  document.body.appendChild(fab);

  document.getElementById("pickCancelBtn").addEventListener("click", cancelPickMode);
  fab.addEventListener("click", confirmPickMode);
}

async function startPickMode({ vault, existingRepoIds = [], maxItems = 10 } = {}) {
  if (!vault) return;
  const existing = new Set(existingRepoIds.map(Number));
  if (existing.size >= maxItems) {
    showToast("Brankas sudah penuh.", true);
    vaults?.reopenDetail(vault);
    return;
  }

  // Pastikan yang tampil adalah katalog utama (bukan tampilan brankas bersama / Owner Console)
  if (sharedModeActive) {
    window.history.replaceState({}, "", window.location.pathname);
    document.getElementById("sharedVaultView")?.classList.add("hidden");
    document.getElementById("vaultMainView")?.classList.remove("hidden");
    sharedModeActive = false;
    await loadRepositories();
  }
  if (state.isAdminView || state.isTrelonsView) showView("vault");
  if (!state.repos.length) await loadRepositories();

  pickMode = { vault, existing, max: maxItems, selected: new Set(), saving: false };
  document.body.classList.add("picking");

  const bar = document.getElementById("pickBar");
  const navH = document.querySelector(".navbar")?.offsetHeight;
  if (navH) document.documentElement.style.setProperty("--nav-h", navH + "px");
  document.getElementById("pickBarName").textContent = vault.name || "Brankas";
  bar.classList.remove("hidden");
  document.getElementById("pickFab").classList.remove("hidden");

  renderRepositories();
  updatePickUI();
  window.scrollTo({ top: 0 });
}

// Perbarui penghitung, tombol ceklis, dan status disabled checkbox tanpa menggambar ulang daftar
function updatePickUI() {
  if (!pickMode) return;
  const n = pickMode.selected.size;
  const slots = pickSlots();
  const fab = document.getElementById("pickFab");

  document.getElementById("pickFabCount").textContent = String(n);
  fab.disabled = n === 0 || pickMode.saving;
  fab.setAttribute("aria-label", n ? `Tambahkan ${n} repo ke brankas` : "Belum ada repo dipilih");
  document.getElementById("pickBarCount").textContent = `${n}/${slots}`;

  const full = n >= slots;
  document.querySelectorAll("#repoGrid .pick-check").forEach((cb) => {
    const id = Number(cb.dataset.id);
    if (pickMode.existing.has(id)) return;
    cb.disabled = !cb.checked && full;
  });
}

function togglePick(input) {
  if (!pickMode || pickMode.saving) return;
  const id = Number(input.dataset.id);
  if (!Number.isFinite(id) || pickMode.existing.has(id)) return;

  if (input.checked) {
    if (pickMode.selected.size >= pickSlots()) {
      input.checked = false;
      showToast("Slot brankas sudah penuh.", true);
      return;
    }
    pickMode.selected.add(id);
  } else {
    pickMode.selected.delete(id);
  }
  input.closest(".repo-card")?.classList.toggle("is-picked", input.checked);
  updatePickUI();
}

function exitPickMode() {
  pickMode = null;
  document.body.classList.remove("picking");
  document.getElementById("pickBar")?.classList.add("hidden");
  document.getElementById("pickFab")?.classList.add("hidden");
  if (!sharedModeActive) renderRepositories();
}

// Dipakai saat user pindah ke menu lain: minta konfirmasi bila ada pilihan, lalu keluar dari mode pilih
function leavePickMode() {
  if (!pickMode) return true;
  const n = pickMode.selected.size;
  if (n > 0 && !confirm(`Batalkan ${n} pilihan repo?`)) return false;
  exitPickMode();
  return true;
}

function cancelPickMode() {
  if (!pickMode || pickMode.saving) return;
  const vault = pickMode.vault;
  if (!leavePickMode()) return;
  vaults?.reopenDetail(vault);
}

async function confirmPickMode() {
  if (!pickMode || pickMode.saving || pickMode.selected.size === 0) return;
  const { vault } = pickMode;
  const ids = Array.from(pickMode.selected);
  pickMode.saving = true;
  updatePickUI();

  try {
    await db.addVaultItems(vault.id, ids);
  } catch (err) {
    // Gagal simpan: tetap di mode pilih, pilihan user tidak dihapus
    if (pickMode) pickMode.saving = false;
    updatePickUI();
    showToast(err.message || "Gagal menambahkan repo ke brankas", true);
    return;
  }

  exitPickMode();
  showToast(`${ids.length} repo ditambahkan ke brankas`);
  await vaults?.reopenDetail(vault);
}

// Satu tampilan utama aktif sekali waktu: "vault" (katalog), "owner" (Owner Console), "trelons" (Trelons AI)
function showView(name) {
  const views = { vault: "vaultMainView", owner: "adminDashboardView", trelons: "trelonsView" };
  Object.entries(views).forEach(([key, id]) => {
    document.getElementById(id)?.classList.toggle("hidden", key !== name);
  });
  state.isAdminView = name === "owner";
  state.isTrelonsView = name === "trelons";
  document.body.classList.toggle("in-trelons", name === "trelons");
  sideMenu?.setActive(name === "vault" ? "home" : name);
}

async function toggleAdminDashboard(show) {
  if (show && state.role === "admin") {
    showView("owner");
    await renderAdminStats();
  } else {
    showView("vault");
  }
}

async function renderAdminStats() {
  try {
    const stats = await db.getAnalyticsSummary();
    document.getElementById("statUniqueVisitors").textContent = stats.uniqueVisitors;
    document.getElementById("statPageViews").textContent = stats.totalPageViews;
    document.getElementById("statTotalClones").textContent = stats.totalClones;
    document.getElementById("statTotalRepos").textContent = state.repos.length;

    const chartBox = document.getElementById("trafficChart");
    const maxVal = Math.max(...stats.last7Days.map((d) => d.visitors), 5);
    chartBox.innerHTML = stats.last7Days
      .map((day) => {
        const heightPct = Math.max(12, Math.round((day.visitors / maxVal) * 100));
        return `
        <div class="bar-col">
          <span class="bar-val">${day.visitors}</span>
          <div class="bar-fill" style="height: ${heightPct}%" title="${escapeHtml(day.date)}: ${day.visitors} visitors, ${day.clones} clones"></div>
          <span class="bar-label">${escapeHtml(day.label)}</span>
        </div>
      `;
      })
      .join("");

    const topRepos = [...state.repos].sort((a, b) => (b.clone_count || 0) - (a.clone_count || 0)).slice(0, 5);
    document.getElementById("topReposList").innerHTML = topRepos
      .map(
        (r, idx) => `
      <div class="stat-row">
        <span><strong>#${idx + 1}</strong> ${escapeHtml(r.owner)}/${escapeHtml(r.name)}</span>
        <span class="stat-pill">${r.clone_count || 0} clones</span>
      </div>
    `
      )
      .join("");

    document.getElementById("activityLogList").innerHTML = stats.recentLogs
      .map(
        (log) => `
      <div class="log-item">
        <span class="log-badge ${String(log.event_type).replace(/[^\w-]/g, "")}">${escapeHtml(log.event_type)}</span>
        <span class="log-detail">${escapeHtml(log.detail || "-")}</span>
        <span class="log-time">${new Date(log.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
    `
      )
      .join("");
  } catch (err) {
    showToast("Gagal memuat statistik admin: " + err.message, true);
  }
}

let toastTimer = null;
const TOAST_OK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const TOAST_ERR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 7v6M12 17h.01"/></svg>`;

function showToast(msg, isError = false) {
  const toast = document.getElementById("toast");
  toast.querySelector(".toast-icon").innerHTML = isError ? TOAST_ERR : TOAST_OK;
  toast.querySelector(".toast-text").textContent = msg;
  toast.className = `toast show ${isError ? "error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), isError ? 3400 : 2600);
}
