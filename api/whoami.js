// GET /api/whoami — memberi tahu browser apakah sesi login ini milik owner.
// Email/ID admin TIDAK lagi ditaruh di js/config.js; verifikasi dilakukan di server.
// Env var di Vercel: SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_USER_ID (diutamakan) / ADMIN_EMAIL (cadangan)
// Catatan: ini hanya untuk menampilkan/menyembunyikan UI. Hak akses sebenarnya tetap dijaga RLS Supabase.

export const config = { maxDuration: 10 };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers?.authorization || ""));
  const token = m ? m[1].trim() : "";
  if (!token) return res.status(200).json({ owner: false });

  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const anon = process.env.SUPABASE_ANON_KEY;
  const adminUserId = (process.env.ADMIN_USER_ID || "").trim();
  const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (!url || !anon || (!adminUserId && !adminEmail)) return res.status(200).json({ owner: false });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(`${url}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anon },
      signal: ctrl.signal
    });
    if (!r.ok) return res.status(200).json({ owner: false });
    const user = await r.json();
    const owner = adminUserId
      ? String(user.id || "") === adminUserId
      : String(user.email || "").toLowerCase() === adminEmail;
    return res.status(200).json({ owner });
  } catch {
    return res.status(200).json({ owner: false });
  } finally {
    clearTimeout(timer);
  }
}
