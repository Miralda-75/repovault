// Helper keamanan terpusat RepoVault

// Escape karakter HTML berbahaya termasuk tanda kutip tunggal (')
export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Hanya izinkan URL GitHub yang valid dengan protokol HTTPS
export function safeGithubUrl(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://github.com/")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") {
      return null;
    }
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

// Bangun perintah git clone dari URL yang sudah divalidasi
export function buildGitCloneCmd(url) {
  const safe = safeGithubUrl(url);
  if (!safe) return "";
  const clean = safe.replace(/\/+$/, "");
  return `git clone ${clean.endsWith(".git") ? clean : clean + ".git"}`;
}
