import { CONFIG } from "./config.js";

// Inisialisasi Supabase dari CDN global window.supabase
const supabase = window.supabase.createClient(
  CONFIG.SUPABASE_URL,
  CONFIG.SUPABASE_ANON_KEY
);

// Buat atau ambil ID unik anonim untuk melacak pengunjung unik
function getVisitorId() {
  let vid = localStorage.getItem("rv_visitor_id");
  if (!vid) {
    vid = "vis_" + Math.random().toString(36).substring(2, 11) + Date.now().toString(36);
    localStorage.setItem("rv_visitor_id", vid);
  }
  return vid;
}

export const db = {
  // --- REPOSITORIES CRUD ---
  async getAllRepos() {
    // Supabase membatasi 1 permintaan maksimal 1000 baris, jadi ambil bertahap
    const PAGE = 1000;
    let all = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("repos")
        .select("*")
        .order("is_pinned", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      all = all.concat(data || []);
      if (!data || data.length < PAGE) break;
    }
    return all;
  },

  async addRepo(repoData) {
    const { data, error } = await supabase
      .from("repos")
      .insert([repoData])
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async updateRepo(id, updates) {
    const { data, error } = await supabase
      .from("repos")
      .update(updates)
      .eq("id", id)
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async deleteRepo(id) {
    const { error } = await supabase
      .from("repos")
      .delete()
      .eq("id", id);
    if (error) throw error;
  },

  async incrementCloneCount(id, currentCount) {
    // Utamakan fungsi database yang cuma bisa +1 (pengunjung tidak perlu izin UPDATE ke tabel repos)
    const { error: rpcError } = await supabase.rpc("increment_clone_count", { p_repo_id: id });
    if (!rpcError) return;

    // Cadangan: cara lama, tetap jalan selama fungsi SQL-nya belum dibuat / policy lama masih ada
    const { error } = await supabase
      .from("repos")
      .update({ clone_count: (currentCount || 0) + 1 })
      .eq("id", id);
    if (error) console.error("Gagal update clone count:", error);
  },

  // --- BRANKAS PRIBADI (dipakai js/vault.js) ---
  async getMyVaults() {
    const session = await this.getCurrentSession();
    if (!session?.user) throw new Error("Silakan Sign In dulu.");
    const { data, error } = await supabase
      .from("vaults")
      .select("*")
      .eq("owner_id", session.user.id);
    if (error) throw error;
    const vaults = data || [];

    // Hitung isi tiap brankas (tanpa bergantung pada relasi foreign key)
    const counts = {};
    if (vaults.length) {
      const { data: items, error: itemsError } = await supabase
        .from("vault_items")
        .select("vault_id")
        .in("vault_id", vaults.map((v) => v.id));
      if (itemsError) throw itemsError;
      (items || []).forEach((i) => {
        counts[i.vault_id] = (counts[i.vault_id] || 0) + 1;
      });
    }
    return vaults
      .map((v) => ({ ...v, item_count: counts[v.id] || 0 }))
      .sort((x, y) => String(x.created_at || "").localeCompare(String(y.created_at || "")));
  },

  async createVault(name) {
    const session = await this.getCurrentSession();
    if (!session?.user) throw new Error("Silakan Sign In dulu.");
    const slug = Array.from(crypto.getRandomValues(new Uint8Array(12)))
      .map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36])
      .join("");
    const { data, error } = await supabase
      .from("vaults")
      .insert([{ name, slug, owner_id: session.user.id }])
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  async deleteVault(id) {
    const { error } = await supabase.from("vaults").delete().eq("id", id);
    if (error) throw error;
  },

  async getVaultItems(vaultId) {
    const { data, error } = await supabase
      .from("vault_items")
      .select("id, repo_id")
      .eq("vault_id", vaultId)
      .order("id", { ascending: true });
    if (error) throw error;
    return data || [];
  },

  async addVaultItems(vaultId, repoIds) {
    const rows = repoIds.map((repo_id) => ({ vault_id: vaultId, repo_id }));
    const { error } = await supabase.from("vault_items").insert(rows);
    if (error) throw error;
  },

  async removeVaultItem(itemId) {
    const { error } = await supabase.from("vault_items").delete().eq("id", itemId);
    if (error) throw error;
  },

  // Brankas bersama (?b=slug): dibaca lewat fungsi SQL, lihat supabase-vaults.sql
  async getPublicVault(slug) {
    const { data, error } = await supabase.rpc("get_public_vault", { p_slug: slug });
    if (error) throw error;
    return data || null;
  },

  // --- ANALYTICS & TRACKING ---
  async logEvent(eventType, detail = "") {
    try {
      const { error } = await supabase.from("analytics_events").insert([
        {
          event_type: eventType,
          detail,
          visitor_id: getVisitorId()
        }
      ]);
      // supabase-js tidak melempar error saat insert ditolak (RLS / constraint), jadi cek manual
      if (error) console.warn(`Analytics "${eventType}" ditolak database:`, error.message || error);
    } catch (err) {
      console.warn("Analytics log skipped:", err);
    }
  },

  // Cek kesehatan dari browser: waktu respons database
  async ping() {
    const t0 = performance.now();
    try {
      const { error } = await supabase.from("repos").select("id").limit(1);
      return { ok: !error, ms: Math.round(performance.now() - t0) };
    } catch {
      return { ok: false, ms: null };
    }
  },

  // Perkiraan pemakaian Trelons hari ini (fungsi SQL rv_trelons_usage_today); null kalau belum dipasang
  async getTrelonsUsageToday(tz) {
    try {
      const { data, error } = await supabase.rpc("rv_trelons_usage_today", { p_tz: tz });
      if (error) return null;
      return Number(data) || 0;
    } catch {
      return null;
    }
  },

  // Statistik Owner Console: dihitung di database oleh fungsi SQL rv_owner_stats (semua event, bukan 500 terakhir).
  // Hanya owner yang bisa memanggilnya; user lain mendapat error "forbidden". SQL: supabase-owner-stats.sql
  async getOwnerStats() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Jakarta";
    const { data, error } = await supabase.rpc("rv_owner_stats", { p_tz: tz });
    if (error) throw error;
    return data;
  },

  // Cadangan lama (hanya 500 event terakhir). Dipakai HANYA bila fungsi SQL belum dipasang.
  async getAnalyticsSummary() {
    const { data, error } = await supabase
      .from("analytics_events")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500);

    if (error) throw error;
    const events = data || [];

    const uniqueVisitors = new Set(events.map((e) => e.visitor_id)).size;
    const totalPageViews = events.filter((e) => e.event_type === "page_view").length;
    const totalClones = events.filter((e) => e.event_type === "git_clone").length;
    const totalSignups = events.filter((e) => e.event_type === "user_signup").length;

    // Hitung trafik 7 hari terakhir
    const last7Days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split("T")[0];
      const dayLabel = d.toLocaleDateString("id-ID", { weekday: "short" });

      const dayEvents = events.filter((e) => e.created_at && e.created_at.startsWith(dateStr));
      const visitorsCount = new Set(dayEvents.map((e) => e.visitor_id)).size;
      const clonesCount = dayEvents.filter((e) => e.event_type === "git_clone").length;

      last7Days.push({
        date: dateStr,
        label: dayLabel,
        visitors: visitorsCount,
        clones: clonesCount
      });
    }

    return {
      uniqueVisitors,
      totalPageViews,
      totalClones,
      totalSignups,
      recentLogs: events.slice(0, 15),
      last7Days
    };
  },

  // --- AUTHENTICATION (USER BIASA VIA SUPABASE AUTH) ---
  // Login & daftar hanya lewat akun Google (akun baru dibuat otomatis saat pertama kali masuk)
  async signInWithGoogle() {
    const redirectTo = window.location.origin + window.location.pathname;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo, queryParams: { prompt: "select_account" } }
    });
    if (error) throw error;
  },

  onAuthChange(callback) {
    return supabase.auth.onAuthStateChange(callback);
  },

  async signOutUser() {
    await supabase.auth.signOut();
  },

  async getCurrentSession() {
    const { data } = await supabase.auth.getSession();
    return data.session;
  }
};
