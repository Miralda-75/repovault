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
    const { data, error } = await supabase
      .from("repos")
      .select("*")
      .order("is_pinned", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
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

  // --- ANALYTICS & TRACKING ---
  async logEvent(eventType, detail = "") {
    try {
      await supabase.from("analytics_events").insert([
        {
          event_type: eventType,
          detail,
          visitor_id: getVisitorId()
        }
      ]);
    } catch (err) {
      console.warn("Analytics log skipped:", err);
    }
  },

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
  async signInUser(email, password) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data.user;
  },

  async signUpUser(email, password) {
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) throw error;
    await this.logEvent("user_signup", email);
    return data.user;
  },

  async signOutUser() {
    await supabase.auth.signOut();
  },

  async getCurrentSession() {
    const { data } = await supabase.auth.getSession();
    return data.session;
  }
};
