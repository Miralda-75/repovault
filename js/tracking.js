// Helper pencatatan event Owner Console (Tahap 2).
// Format `detail` sengaja berupa teks biasa supaya tabel analytics_events tidak perlu diubah:
//   click_github     -> "<repo_id atau 0>|<owner>/<nama repo>"
//   visit_source     -> "tiktok" | "google" | "whatsapp" | "direct" | host lain
//   search_no_result -> teks pencarian (huruf kecil, maks 80 karakter)
//   trelons_chat     -> "" (penghitung pemakaian Trelons harian)

// Kata kunci -> label sumber. Dicocokkan ke utm_source atau host referrer.
const SOURCE_RULES = [
  [/tiktok/, "tiktok"],
  [/google|googlequicksearchbox/, "google"],
  [/whatsapp|wa\.me/, "whatsapp"],
  [/instagram/, "instagram"],
  [/facebook|fb\.com|(^|\.)fb$/, "facebook"],
  [/youtube|youtu\.be/, "youtube"],
  [/(^|\.)t\.co$|twitter|(^|\.)x\.com$/, "x"],
  [/telegram|(^|\.)t\.me$/, "telegram"],
  [/github/, "github"],
  [/discord/, "discord"],
  [/reddit/, "reddit"],
  [/bing|duckduckgo|yahoo|brave|ecosia/, "search-lain"]
];

function labelFrom(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (!s) return "";
  for (const [re, label] of SOURCE_RULES) {
    if (re.test(s)) return label;
  }
  // Sumber tak dikenal: simpan apa adanya tapi dibersihkan & dipendekkan
  return s.replace(/^www\./, "").replace(/[^a-z0-9._-]/g, "").slice(0, 30);
}

// Sumber pengunjung: utm_source diutamakan, lalu referrer, kalau kosong = "direct".
export function detectVisitSource() {
  try {
    const utm = new URLSearchParams(window.location.search).get("utm_source");
    const fromUtm = labelFrom(utm);
    if (fromUtm) return fromUtm;

    const ref = document.referrer;
    if (ref) {
      // Aplikasi Android (mis. android-app://com.google.android.googlequicksearchbox)
      if (/^android-app:\/\//i.test(ref)) return labelFrom(ref.replace(/^android-app:\/\//i, "")) || "direct";
      const host = new URL(ref).hostname;
      if (host === window.location.hostname) return "direct"; // pindah halaman internal
      return labelFrom(host) || "direct";
    }
  } catch {
    // Referrer tidak bisa dibaca -> anggap direct
  }
  return "direct";
}

// Rapikan teks pencarian sebelum disimpan: huruf kecil, spasi tunggal, maks 80 karakter.
export function cleanQuery(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

// "https://github.com/owner/repo(.git)" -> "owner/repo" (null kalau bukan URL repo)
export function repoKeyFromUrl(href) {
  try {
    const u = new URL(href);
    if (u.hostname !== "github.com") return null;
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return `${parts[0]}/${parts[1].replace(/\.git$/i, "")}`;
  } catch {
    return null;
  }
}
