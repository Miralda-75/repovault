// Menu samping (dibuka dari tombol akun di kanan atas) + tema terang/gelap — RepoVault

const THEME_KEY = "rv_theme";

const AVATAR_ROBOT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4.5"/><circle cx="12" cy="3.5" r="1"/><circle cx="9" cy="14" r="1.1" fill="currentColor"/><circle cx="15" cy="14" r="1.1" fill="currentColor"/><path d="M2 13v3M22 13v3"/></svg>`;
const AVATAR_ANON = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="8.5" r="4.2"/><path d="M3.5 21c0-4.6 3.8-8 8.5-8s8.5 3.4 8.5 8z"/></svg>`;
const GOOGLE_G = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
const LOGOUT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5M5 12h11"/></svg>`;

function getSavedTheme() {
  try {
    const val = localStorage.getItem(THEME_KEY);
    return val === "light" || val === "dark" ? val : "auto";
  } catch {
    return "auto";
  }
}

function isLightNow() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr) return attr === "light";
  return !(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function updateThemeColorMeta() {
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = isLightNow() ? "#f3efe6" : "#14120e";
}

function applyTheme(mode) {
  if (mode === "light" || mode === "dark") {
    document.documentElement.setAttribute("data-theme", mode);
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // Abaikan jika localStorage penuh/diblokir
  }
  updateThemeColorMeta();
}

export function initSideMenu({ onHome, onOpenVaults, onOpenTrelons, onToggleAdmin, onAuth } = {}) {
  const $ = (id) => document.getElementById(id);
  const toggleBtn = $("accountBtn");
  const menu = $("sideMenu");
  const backdrop = $("sideMenuBackdrop");
  const avatarEl = $("sideAvatar");
  const nameEl = $("sideName");
  const emailEl = $("sideEmail");
  const vaultsBtn = $("sideVaultsBtn");
  const ownerBtn = $("sideOwnerBtn");
  const authBtn = $("authBtn");
  const themeSwitch = $("themeSwitch");
  if (!menu || !toggleBtn) return { close() {}, refresh() {}, setActive() {} };

  const isOpen = () => menu.classList.contains("is-open");

  function open() {
    backdrop.classList.remove("hidden");
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      menu.classList.add("is-open");
    });
    menu.setAttribute("aria-hidden", "false");
    toggleBtn.setAttribute("aria-expanded", "true");
    document.body.classList.add("side-open");
    menu.focus({ preventScroll: true });
  }

  function close({ restoreFocus = true } = {}) {
    if (!isOpen() && backdrop.classList.contains("hidden")) return;
    menu.classList.remove("is-open");
    backdrop.classList.remove("is-open");
    menu.setAttribute("aria-hidden", "true");
    toggleBtn.setAttribute("aria-expanded", "false");
    document.body.classList.remove("side-open");
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => {
      if (!isOpen()) backdrop.classList.add("hidden");
    }, reduce ? 0 : 230);
    if (restoreFocus) toggleBtn.focus({ preventScroll: true });
  }

  toggleBtn.addEventListener("click", () => (isOpen() ? close() : open()));
  backdrop.addEventListener("click", () => close());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) close();
  });

  menu.addEventListener("click", (e) => {
    const item = e.target.closest("[data-side]");
    if (!item) return;
    const action = item.getAttribute("data-side");
    close({ restoreFocus: false });
    if (action === "home") onHome?.();
    else if (action === "vaults") onOpenVaults?.();
    else if (action === "trelons") onOpenTrelons?.();
    else if (action === "owner") onToggleAdmin?.();
    else if (action === "auth") onAuth?.();
  });

  // Tema: saklar nyala = Light Mode, mati = Dark Mode
  function syncSwitch() {
    themeSwitch?.setAttribute("aria-checked", isLightNow() ? "true" : "false");
  }
  applyTheme(getSavedTheme());
  syncSwitch();
  themeSwitch?.addEventListener("click", () => {
    applyTheme(isLightNow() ? "dark" : "light");
    syncSwitch();
  });
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (getSavedTheme() === "auto") {
      updateThemeColorMeta();
      syncSwitch();
    }
  });

  function setAvatar({ role, avatarUrl }) {
    avatarEl.className = "side-avatar";
    avatarEl.innerHTML = "";
    if (role === "guest") {
      avatarEl.classList.add("is-guest");
      avatarEl.innerHTML = AVATAR_ROBOT;
      return;
    }
    const showAnon = () => {
      avatarEl.querySelector("img")?.remove();
      avatarEl.classList.add("is-anon");
      avatarEl.insertAdjacentHTML("afterbegin", AVATAR_ANON);
    };
    if (typeof avatarUrl === "string" && /^https:\/\//i.test(avatarUrl)) {
      const img = document.createElement("img");
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.decoding = "async";
      img.addEventListener("error", showAnon);
      img.src = avatarUrl;
      avatarEl.appendChild(img);
    } else {
      showAnon();
    }
    const badge = document.createElement("span");
    badge.className = "side-avatar-badge";
    badge.innerHTML = GOOGLE_G;
    avatarEl.appendChild(badge);
  }

  return {
    close,
    // Perbarui isi menu sesuai akun yang sedang masuk
    refresh({ role = "guest", name = "", email = "", avatarUrl = "" } = {}) {
      const loggedIn = role === "user" || role === "admin";
      setAvatar({ role, avatarUrl });

      nameEl.textContent = loggedIn ? name || email.split("@")[0] || "Pengguna" : "Tamu";
      emailEl.textContent = loggedIn ? email : "";
      emailEl.classList.toggle("hidden", !loggedIn);

      vaultsBtn?.classList.toggle("is-locked", !loggedIn);
      vaultsBtn?.setAttribute("aria-disabled", loggedIn ? "false" : "true");
      ownerBtn?.classList.toggle("hidden", role !== "admin");

      if (loggedIn) {
        authBtn.classList.remove("is-google");
        authBtn.innerHTML = `${LOGOUT_ICON}<span>Keluar</span>`;
      } else {
        authBtn.classList.add("is-google");
        authBtn.innerHTML = `${GOOGLE_G}<span>Masuk dengan Google</span>`;
      }
    },
    // Tandai menu yang sedang aktif: "home", "trelons", atau "owner"
    setActive(name) {
      $("sideHomeBtn")?.classList.toggle("is-active", name === "home");
      $("trelonsNavBtn")?.classList.toggle("is-active", name === "trelons");
      ownerBtn?.classList.toggle("is-active", name === "owner");
    }
  };
}
