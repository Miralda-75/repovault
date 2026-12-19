// Modul Bottom Navigation, Sheet "My", dan Tema Terang/Gelap — RepoVault

const THEME_KEY = "rv_theme";

function getSavedTheme() {
  try {
    const val = localStorage.getItem(THEME_KEY);
    return val === "light" || val === "dark" ? val : "auto";
  } catch {
    return "auto";
  }
}

function updateThemeColorMeta() {
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  const theme = document.documentElement.getAttribute("data-theme");
  const isDark =
    theme === "dark" ||
    (!theme && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  meta.content = isDark ? "#14120e" : "#f3efe6";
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

export function initBottomNav({ onToggleAdmin, onOpenVaults } = {}) {
  const nav = document.getElementById("bottomNav");
  const vaultBtn = document.getElementById("navVaultsBtn");
  const myBtn = document.getElementById("navMyBtn");
  const mySheet = document.getElementById("mySheetBackdrop");
  const closeMySheetBtn = document.getElementById("closeMySheetBtn");
  const ownerConsoleBtn = document.getElementById("myOwnerConsoleBtn");
  const myAvatarInitial = document.getElementById("myAvatarInitial");
  const myDisplayName = document.getElementById("myDisplayName");
  const myDot = document.getElementById("navMyDot");
  const themeBtns = Array.from(document.querySelectorAll("[data-theme-option]"));

  function syncThemeButtons(current) {
    themeBtns.forEach((btn) => {
      const isMatch = btn.getAttribute("data-theme-option") === current;
      btn.setAttribute("aria-pressed", isMatch ? "true" : "false");
    });
  }

  function openMySheet() {
    if (!mySheet) return;
    mySheet.classList.remove("hidden");
    requestAnimationFrame(() => mySheet.classList.add("is-open"));
    myBtn?.classList.add("active");
    myBtn?.setAttribute("aria-expanded", "true");
  }

  function closeMySheet() {
    if (!mySheet) return;
    mySheet.classList.remove("is-open");
    myBtn?.classList.remove("active");
    myBtn?.setAttribute("aria-expanded", "false");
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      mySheet.classList.add("hidden");
    } else {
      setTimeout(() => {
        if (!mySheet.classList.contains("is-open")) {
          mySheet.classList.add("hidden");
        }
      }, 210);
    }
  }

  // Event tombol nav bawah
  myBtn?.addEventListener("click", () => {
    if (mySheet && !mySheet.classList.contains("hidden")) {
      closeMySheet();
    } else {
      openMySheet();
    }
  });

  vaultBtn?.addEventListener("click", () => {
    closeMySheet();
    if (typeof onOpenVaults === "function") onOpenVaults();
  });

  closeMySheetBtn?.addEventListener("click", closeMySheet);

  mySheet?.addEventListener("click", (e) => {
    if (e.target === mySheet) closeMySheet();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mySheet && !mySheet.classList.contains("hidden")) {
      closeMySheet();
    }
  });

  ownerConsoleBtn?.addEventListener("click", () => {
    closeMySheet();
    if (typeof onToggleAdmin === "function") onToggleAdmin();
  });

  // Inisialisasi tema
  const initialTheme = getSavedTheme();
  applyTheme(initialTheme);
  syncThemeButtons(initialTheme);

  themeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-theme-option") || "auto";
      applyTheme(mode);
      syncThemeButtons(mode);
    });
  });

  // Ikuti perubahan tema perangkat saat mode Otomatis aktif
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (getSavedTheme() === "auto") updateThemeColorMeta();
  });

  // Sembunyikan bar bawah saat input fokus di HP agar tidak menutupi keyboard
  const isTextField = (el) =>
    el &&
    (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") &&
    !["checkbox", "radio", "button", "submit"].includes((el.type || "").toLowerCase());

  document.addEventListener("focusin", (e) => {
    if (window.innerWidth < 900 && isTextField(e.target)) {
      nav?.classList.add("is-keyboard-open");
    }
  });

  document.addEventListener("focusout", () => {
    setTimeout(() => {
      if (!isTextField(document.activeElement)) {
        nav?.classList.remove("is-keyboard-open");
      }
    }, 80);
  });

  return {
    closeMySheet,
    refresh({ role = "guest", userEmail = "" } = {}) {
      const loggedIn = role === "user" || role === "admin";
      if (myDot) myDot.classList.toggle("hidden", !loggedIn);

      if (ownerConsoleBtn) {
        ownerConsoleBtn.classList.toggle("hidden", role !== "admin");
      }

      if (myDisplayName && myAvatarInitial) {
        if (role === "admin") {
          myDisplayName.textContent = "Owner";
          myAvatarInitial.textContent = "O";
        } else if (role === "user" && userEmail) {
          const shortName = String(userEmail).split("@")[0] || "User";
          myDisplayName.textContent = shortName;
          myAvatarInitial.textContent = shortName.charAt(0).toUpperCase();
        } else {
          myDisplayName.textContent = "Tamu";
          myAvatarInitial.textContent = "T";
        }
      }
    }
  };
}
