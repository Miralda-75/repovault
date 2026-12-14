import { CONFIG } from "./config.js";
import { db } from "./supabase-client.js";
import { fetchGitHubRepoInfo } from "./github-api.js";
import { initTrelonsAgent } from "./trelons-agent.js";

// Jumlah repo yang ditampilkan sekali muncul (tombol "Lihat lebih" menambah sebanyak ini)
const PAGE_SIZE = 50;

// State Aplikasi
let state = {
  repos: [],
  activeCategory: "All",
  searchQuery: "",
  role: "guest", // 'guest' | 'user' | 'admin'
  userEmail: null,
  isAdminView: false,
  editingRepoId: null,
  visibleCount: PAGE_SIZE,
  userBookmarks: JSON.parse(localStorage.getItem("rv_user_bookmarks") || "[]")
};

let searchTimer = null; // penunda pencarian (debounce)
let currentFiltered = []; // hasil filter terakhir, dipakai tombol "Lihat lebih"

// Inisialisasi saat halaman dimuat
document.addEventListener("DOMContentLoaded", async () => {
  checkSavedAuth();
  setupEventListeners();

  initTrelonsAgent(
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

  await loadRepositories();

  if (!sessionStorage.getItem("rv_session_logged")) {
    sessionStorage.setItem("rv_session_logged", "1");
    await db.logEvent("page_view", "Visited RepoVault");
  }
});

function checkSavedAuth() {
  db.getCurrentSession().then((session) => {
    if (session?.user) {
      const isOwner = session.user.email.toLowerCase() === CONFIG.ADMIN_EMAIL.toLowerCase();
      state.role = isOwner ? "admin" : "user";
      state.userEmail = isOwner ? "Owner (Admin)" : session.user.email;
    }
    updateAuthUI();
  });
}

async function loadRepositories() {
  const grid = document.getElementById("repoGrid");
  grid.innerHTML = `<div class="loading-state">Memuat brankas dari cloud...</div>`;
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
  const authBtn = document.getElementById("authBtn");
  const addRepoBtn = document.getElementById("addRepoBtn");
  const roleBadge = document.getElementById("roleBadge");
  const brandTrigger = document.getElementById("brandSecretTrigger");

  if (state.role === "admin") {
    authBtn.textContent = "Sign Out";
    addRepoBtn.classList.remove("hidden");
    roleBadge.textContent = "OWNER";
    roleBadge.className = "role-badge admin";
    brandTrigger.title = "Klik Logo Brankas untuk buka/tutup Owner Console";
  } else if (state.role === "user") {
    authBtn.textContent = "Sign Out";
    addRepoBtn.classList.add("hidden");
    roleBadge.textContent = state.userEmail.split("@")[0];
    roleBadge.className = "role-badge user";
    brandTrigger.title = "RepoVault";
  } else {
    authBtn.textContent = "Sign In";
    addRepoBtn.classList.add("hidden");
    roleBadge.textContent = "Public";
    roleBadge.className = "role-badge guest";
    brandTrigger.title = "RepoVault";
  }
  if (state.repos.length) renderRepositories();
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
  const cloneCmd = `git clone ${repo.url}.git`;

  return `
      <article class="repo-card" data-id="${repo.id}">
        <div class="card-top">
          <span class="category-pill">${escapeHtml(repo.category)}</span>
          <div class="card-actions-top">
            <button class="icon-btn pin-btn ${isPinned ? "pinned" : ""}" onclick="window.togglePin(${repo.id})" title="Pin Repo">★</button>
            ${
              state.role === "admin"
                ? `<button class="icon-btn" onclick="window.openEditModal(${repo.id})" title="Edit">✎</button>
                   <button class="icon-btn danger" onclick="window.handleDeleteRepo(${repo.id})" title="Hapus">✕</button>`
                : ""
            }
          </div>
        </div>

        <a href="${escapeHtml(repo.url)}" target="_blank" rel="noopener" class="repo-title">
          <span class="repo-owner">${escapeHtml(repo.owner)} /</span> ${escapeHtml(repo.name)}
        </a>

        <p class="repo-desc">${escapeHtml(repo.description || "")}</p>

        ${repo.notes ? `<div class="repo-note"><span>${escapeHtml(repo.notes)}</span></div>` : ""}

        <div class="card-footer">
          <div class="repo-meta">
            <span class="lang-tag"><i class="dot"></i>${escapeHtml(repo.language || "Code")}</span>
            <span class="star-tag">⭐ ${escapeHtml(repo.stars || "0")}</span>
          </div>
          <button class="clone-btn" onclick="window.copyCloneCmd(this, ${repo.id}, '${escapeHtml(cloneCmd)}', ${repo.clone_count || 0})">
            git clone
          </button>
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

window.copyCloneCmd = async (btn, id, cmd, currentCount) => {
  await navigator.clipboard.writeText(cmd);
  const originalText = btn.textContent;
  btn.textContent = "Copied!";
  btn.classList.add("copied");
  showToast(`Tersalin: ${cmd}`);

  setTimeout(() => {
    btn.textContent = originalText;
    btn.classList.remove("copied");
  }, 1800);

  await db.incrementCloneCount(id, currentCount);
  await db.logEvent("git_clone", cmd);
  const target = state.repos.find((r) => r.id === id);
  if (target) target.clone_count = (target.clone_count || 0) + 1;
};

window.togglePin = async (id) => {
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
};

window.openEditModal = (id) => {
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
};

window.handleDeleteRepo = async (id) => {
  if (!confirm("Hapus repository ini dari brankas secara permanen?")) return;
  try {
    await db.deleteRepo(id);
    state.repos = state.repos.filter((r) => r.id !== id);
    renderRepositories();
    showToast("Repository dihapus dari database");
  } catch (err) {
    showToast("Gagal menghapus: " + err.message, true);
  }
};

function locateRepoInVault(repoId) {
  if (state.isAdminView) {
    state.isAdminView = false;
    toggleAdminDashboard(false);
  }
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

  setTimeout(() => {
    const card = document.querySelector(`.repo-card[data-id="${repoId}"]`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add("highlight-pulse");
      setTimeout(() => card.classList.remove("highlight-pulse"), 2600);
    }
  }, 100);
}

function setupEventListeners() {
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

  // Tombol Auth (Sign In / Sign Out)
  document.getElementById("authBtn").addEventListener("click", async () => {
    if (state.role !== "guest") {
      await db.signOutUser();
      state.role = "guest";
      state.userEmail = null;
      state.isAdminView = false;
      toggleAdminDashboard(false);
      updateAuthUI();
      showToast("Berhasil Sign Out");
    } else {
      document.getElementById("authModal").classList.remove("hidden");
    }
  });

  // Form Unified Login
  document.getElementById("authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const emailInput = document.getElementById("authEmailInput").value.trim().toLowerCase();
    const passInput = document.getElementById("authPassInput").value.trim();
    const mode = document.getElementById("authSubmitBtn").dataset.mode || "signin";

    try {
      if (mode === "signup") {
        await db.signUpUser(emailInput, passInput);
        showToast("Pendaftaran berhasil! Silakan Sign In.");
      } else {
        const user = await db.signInUser(emailInput, passInput);
        const isOwner = user.email.toLowerCase() === CONFIG.ADMIN_EMAIL.toLowerCase();

        state.role = isOwner ? "admin" : "user";
        state.userEmail = isOwner ? "Owner (Admin)" : user.email;

        document.getElementById("authModal").classList.add("hidden");
        document.getElementById("authForm").reset();
        updateAuthUI();

        if (isOwner) {
          await db.logEvent("admin_login", "Verified Owner Login");
          showToast("⚡ Owner Verified! Klik logo brankas untuk buka Console.");
        } else {
          showToast(`Masuk sebagai ${user.email}`);
        }
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Switch Tab Sign In / Register
  document.getElementById("toggleAuthMode").addEventListener("click", (e) => {
    e.preventDefault();
    const btn = document.getElementById("authSubmitBtn");
    const title = document.getElementById("authModalTitle");
    if (btn.dataset.mode === "signup") {
      btn.dataset.mode = "signin";
      btn.textContent = "Sign In";
      title.textContent = "Access RepoVault";
      e.target.textContent = "Belum punya akun? Daftar";
    } else {
      btn.dataset.mode = "signup";
      btn.textContent = "Create Account";
      title.textContent = "Register Account";
      e.target.textContent = "Sudah punya akun? Sign In";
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
      btn.textContent = "⚡ Fetch Info";
      btn.disabled = false;
    }
  });

  // Submit Form Add/Edit Repo
  document.getElementById("repoForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      url: document.getElementById("repoUrlInput").value.trim(),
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

  // Tutup Modal
  document.querySelectorAll(".close-modal").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("authModal").classList.add("hidden");
      document.getElementById("repoModal").classList.add("hidden");
    });
  });
}

async function toggleAdminDashboard(show) {
  const vaultView = document.getElementById("vaultMainView");
  const adminView = document.getElementById("adminDashboardView");

  if (show && state.role === "admin") {
    vaultView.classList.add("hidden");
    adminView.classList.remove("hidden");
    await renderAdminStats();
  } else {
    vaultView.classList.remove("hidden");
    adminView.classList.add("hidden");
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
          <div class="bar-fill" style="height: ${heightPct}%" title="${day.date}: ${day.visitors} visitors, ${day.clones} clones"></div>
          <span class="bar-label">${day.label}</span>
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

function showToast(msg, isError = false) {
  const toast = document.getElementById("toast");
  toast.textContent = msg;
  toast.className = `toast show ${isError ? "error" : ""}`;
  setTimeout(() => toast.classList.remove("show"), 2600);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
