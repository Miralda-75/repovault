// GET /api/health — HANYA untuk owner yang sudah login (token Supabase dikirim lewat header Authorization).
// Mengembalikan: ping Supabase, sisa limit GitHub API, pemakaian harian Trelons (perkiraan).
//
// Env var di Vercel (sebagian besar sudah ada dari Trelons):
//   SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_USER_ID (diutamakan) / ADMIN_EMAIL (cadangan)
//   GITHUB_TOKEN          (opsional, membuat limit GitHub jauh lebih besar & akurat)
//   TRELONS_DAILY_BUDGET  (opsional, default 4000 = batas global harian guest 1000 + user 3000)

export const config = { maxDuration: 15 };

const DEFAULT_DAILY_BUDGET = 4000;

function withTimeout(ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return { signal: ctrl.signal, done: () => clearTimeout(timer) };
}

const baseUrl = () => String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");

// Header ke Supabase: key bergaya "sb_..." tidak boleh dipakai sebagai Bearer
function sbHeaders(token) {
  const anon = process.env.SUPABASE_ANON_KEY;
  const h = { apikey: anon, "Content-Type": "application/json" };
  const bearer = token || (anon && !anon.startsWith("sb_") ? anon : null);
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  return h;
}

// "owner" | "forbidden" | "invalid" | "config"
async function verifyOwner(token) {
  const url = baseUrl();
  const anon = process.env.SUPABASE_ANON_KEY;
  const adminUserId = (process.env.ADMIN_USER_ID || "").trim();
  const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (!url || !anon || (!adminUserId && !adminEmail)) return "config";

  const t = withTimeout(5000);
  try {
    const r = await fetch(`${url}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anon },
      signal: t.signal
    });
    if (!r.ok) return "invalid";
    const user = await r.json();
    const ok = adminUserId
      ? String(user.id || "") === adminUserId
      : String(user.email || "").toLowerCase() === adminEmail;
    return ok ? "owner" : "forbidden";
  } catch {
    return "invalid";
  } finally {
    t.done();
  }
}

async function pingSupabase() {
  const t = withTimeout(6000);
  const t0 = Date.now();
  try {
    const r = await fetch(`${baseUrl()}/rest/v1/repos?select=id&limit=1`, {
      headers: sbHeaders(null),
      signal: t.signal
    });
    return { ok: r.ok, ms: Date.now() - t0 };
  } catch {
    return { ok: false, ms: null };
  } finally {
    t.done();
  }
}

async function githubLimit() {
  const t = withTimeout(6000);
  try {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "RepoVault-Health"
    };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    // Endpoint /rate_limit tidak mengurangi jatah limit
    const r = await fetch("https://api.github.com/rate_limit", { headers, signal: t.signal });
    if (!r.ok) return { ok: false, status: r.status };
    const d = await r.json();
    const core = d?.resources?.core || {};
    const search = d?.resources?.search || {};
    return {
      ok: true,
      authenticated: Boolean(process.env.GITHUB_TOKEN),
      remaining: Number(core.remaining) || 0,
      limit: Number(core.limit) || 0,
      reset_at: core.reset ? new Date(core.reset * 1000).toISOString() : null,
      search_remaining: Number(search.remaining) || 0,
      search_limit: Number(search.limit) || 0
    };
  } catch {
    return { ok: false };
  } finally {
    t.done();
  }
}

// Pemakaian Trelons hari ini = jumlah event "trelons_chat" (dicatat browser tiap chat berhasil). Ini PERKIRAAN.
async function trelonsUsage(token, tz) {
  const budget = parseInt(process.env.TRELONS_DAILY_BUDGET, 10) || DEFAULT_DAILY_BUDGET;
  const t = withTimeout(6000);
  try {
    const r = await fetch(`${baseUrl()}/rest/v1/rpc/rv_trelons_usage_today`, {
      method: "POST",
      headers: sbHeaders(token),
      body: JSON.stringify({ p_tz: tz }),
      signal: t.signal
    });
    if (!r.ok) return { ok: false, estimated: true, daily_budget: budget, reason: "sql_belum_dipasang" };
    const used = Number(await r.json()) || 0;
    return {
      ok: true,
      estimated: true,
      used_today: used,
      daily_budget: budget,
      left_percent: Math.max(0, Math.min(100, Math.round(100 - (used / budget) * 100)))
    };
  } catch {
    return { ok: false, estimated: true, daily_budget: budget, reason: "gagal_membaca" };
  } finally {
    t.done();
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers?.authorization || ""));
  const token = m ? m[1].trim() : "";
  if (!token) return res.status(401).json({ error: "Perlu login owner." });

  const who = await verifyOwner(token);
  if (who === "config") return res.status(503).json({ error: "Server belum dikonfigurasi untuk mode owner." });
  if (who === "invalid") return res.status(401).json({ error: "Sesi login tidak valid." });
  if (who !== "owner") return res.status(403).json({ error: "Akses ditolak." });

  // Zona waktu hanya dipakai untuk menentukan "hari ini"; format dibatasi agar aman
  const rawTz = String(req.query?.tz || "");
  const tz = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(rawTz) ? rawTz : "Asia/Jakarta";

  const [supabase, github, trelons] = await Promise.all([
    pingSupabase(),
    githubLimit(),
    trelonsUsage(token, tz)
  ]);

  return res.status(200).json({
    ok: supabase.ok && github.ok,
    checked_at: new Date().toISOString(),
    supabase,
    github,
    trelons
  });
}
