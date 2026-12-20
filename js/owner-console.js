// Tampilan Owner Console (padat, tanpa maskot). Hanya menggambar HTML dari data statistik;
// pengambilan data ada di app.js. Semua teks dari database di-escape.

import { escapeHtml } from "./security.js";

/* ================= FORMAT & NORMALISASI ================= */

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function fmtNum(n) {
  n = num(n);
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(n));
}

const EMPTY_DAY = { visitors: 0, page_views: 0, clones: 0, github_clicks: 0, vaults: 0, trelons_chats: 0 };

// Ubah respons rv_owner_stats (atau data cadangan) jadi bentuk yang pasti lengkap.
// Kalau ada bagian kosong / tidak ada, hasilnya 0 atau daftar kosong — tidak pernah error.
export function normalizeStats(raw, meta = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  let series = (Array.isArray(r.series) ? r.series : []).map((d) => ({
    day: String(d?.day || ""),
    visitors: num(d?.visitors),
    page_views: num(d?.page_views),
    clones: num(d?.clones),
    github_clicks: num(d?.github_clicks),
    vaults: num(d?.vaults),
    trelons_chats: num(d?.trelons_chats)
  }));
  while (series.length < 7) series.unshift({ day: "", ...EMPTY_DAY });
  series = series.slice(-7);

  const list = (a) => (Array.isArray(a) ? a : []);
  const totals = r.totals && typeof r.totals === "object" ? r.totals : {};

  return {
    ready: meta.ready !== false, // false = fungsi SQL belum dipasang
    legacy: Boolean(meta.legacy),
    generatedAt: r.generated_at || null,
    series,
    today: series[6],
    yesterday: series[5],
    sources: list(r.sources)
      .map((s) => ({ source: String(s?.source || ""), count: num(s?.count) }))
      .filter((s) => s.source && s.count > 0),
    noResults: list(r.no_results)
      .map((q) => ({ query: String(q?.query || ""), count: num(q?.count) }))
      .filter((q) => q.query && q.count > 0),
    popular: list(r.popular)
      .map((p) => ({ name: String(p?.name || ""), clicks: num(p?.clicks) }))
      .filter((p) => p.name && p.clicks > 0),
    recent: list(r.recent).map((e) => ({
      event_type: String(e?.event_type || ""),
      detail: String(e?.detail || ""),
      created_at: e?.created_at || null
    })),
    totals: {
      events: num(totals.events),
      visitors: num(totals.visitors),
      page_views: num(totals.page_views),
      clones: num(totals.clones),
      github_clicks: num(totals.github_clicks)
    },
    vaults: {
      available: Boolean(r.vaults?.available),
      total: r.vaults?.total == null ? null : num(r.vaults.total)
    }
  };
}

function dayLabel(day, i) {
  const d = new Date(`${day}T00:00:00`);
  if (!day || Number.isNaN(d.getTime())) return String(i + 1);
  return d.toLocaleDateString("id-ID", { weekday: "short" });
}

export function deltaInfo(today, yesterday) {
  today = num(today);
  yesterday = num(yesterday);
  if (!today && !yesterday) return { text: "0%", cls: "flat" };
  if (!yesterday) return { text: "baru", cls: "up" };
  const pct = Math.round(((today - yesterday) / yesterday) * 100);
  if (pct > 0) return { text: `↑ +${pct}%`, cls: "up" };
  if (pct < 0) return { text: `↓ ${pct}%`, cls: "down" };
  return { text: "0%", cls: "flat" };
}

/* ================= IKON (SVG kecil) ================= */

const svg = (d) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const ICON = {
  users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3c2.2.6 3.5 2.5 3.5 5.7"/>'),
  click: svg('<path d="M9 3v3M3 9h3M4.9 4.9l2.1 2.1M13 13l7 2.5-3 1.5-1.5 3z"/><path d="M12 8.5A3.5 3.5 0 1 0 8.5 12"/>'),
  folder: svg('<path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2.5h6.5A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>'),
  vault: svg('<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8 7V5.5A2.5 2.5 0 0 1 10.5 3h3A2.5 2.5 0 0 1 16 5.5V7"/><circle cx="12" cy="13.5" r="1.8"/>'),
  spark: svg('<path d="M12 2.5c.8 5.5 3.9 8.7 9.5 9.5-5.6.8-8.7 4-9.5 9.5-.8-5.5-3.9-8.7-9.5-9.5 5.6-.8 8.7-4 9.5-9.5z"/>'),
  github: svg('<path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>'),
  db: svg('<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v13c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-13M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>'),
  terminal: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7.5 10 3 2.5-3 2.5M13 15h4"/>'),
  chart: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  pie: svg('<path d="M21 12A9 9 0 1 1 12 3v9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>'),
  trophy: svg('<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4.5v1.5A3.5 3.5 0 0 0 8 11M16 6h3.5v1.5A3.5 3.5 0 0 1 16 11M12 13v4M8 20h8M10 17h4"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>')
};

/* ================= KOMPONEN KECIL ================= */

function sparkSvg(values) {
  const w = 100;
  const h = 30;
  const pad = 3;
  const max = Math.max(...values.map(num), 1);
  const n = values.length;
  const pts = values.map((v, i) => [(i / (n - 1)) * w, h - pad - (num(v) / max) * (h - pad * 2)]);
  const line = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  return (
    `<svg class="oc-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">` +
    `<polygon class="oc-spark-area" points="0,${h} ${line} ${w},${h}"/>` +
    `<polyline class="oc-spark-line" points="${line}"/></svg>`
  );
}

function kpiCard({ label, icon, value, delta, sub, series }) {
  return `
    <article class="oc-card oc-kpi">
      <div class="oc-kpi-label"><span class="oc-ico">${icon}</span><span>${escapeHtml(label)}</span></div>
      <div class="oc-kpi-main">
        <strong class="oc-kpi-val">${escapeHtml(value)}</strong>
        ${delta ? `<span class="oc-delta ${delta.cls}">${escapeHtml(delta.text)}</span>` : ""}
      </div>
      <div class="oc-kpi-sub">${escapeHtml(sub)}</div>
      ${sparkSvg(series)}
    </article>`;
}

function empty(text = "Belum ada data") {
  return `<p class="oc-empty">${escapeHtml(text)}</p>`;
}

/* ================= KARTU STATISTIK (4 kartu atas) ================= */

// repoInfo: { total, newToday, series[7] } dihitung dari state.repos (bukan dari event)
export function renderKpis(el, stats, repoInfo) {
  const t = stats.today;
  const y = stats.yesterday;
  const vaultsOk = stats.vaults.available;

  el.innerHTML = [
    kpiCard({
      label: "Pengunjung Unik",
      icon: ICON.users,
      value: fmtNum(t.visitors),
      delta: deltaInfo(t.visitors, y.visitors),
      sub: `vs kemarin: ${fmtNum(y.visitors)}`,
      series: stats.series.map((d) => d.visitors)
    }),
    kpiCard({
      label: "Git Clone",
      icon: ICON.terminal,
      value: fmtNum(t.clones),
      delta: deltaInfo(t.clones, y.clones),
      sub: `vs kemarin: ${fmtNum(y.clones)} · total ${fmtNum(stats.totals.clones)}`,
      series: stats.series.map((d) => d.clones)
    }),
    kpiCard({
      label: "Total Repo",
      icon: ICON.folder,
      value: fmtNum(repoInfo.total),
      delta: null,
      sub: `+${fmtNum(repoInfo.newToday)} hari ini`,
      series: repoInfo.series
    }),
    kpiCard({
      label: "Brankas Dibuat",
      icon: ICON.vault,
      value: vaultsOk ? fmtNum(t.vaults) : "—",
      delta: vaultsOk ? deltaInfo(t.vaults, y.vaults) : null,
      sub: vaultsOk
        ? `vs kemarin: ${fmtNum(y.vaults)} · total ${fmtNum(stats.vaults.total)}`
        : "Tidak terbaca (cek SQL / RLS)",
      series: stats.series.map((d) => d.vaults)
    })
  ].join("");
}

/* ================= KESEHATAN SISTEM ================= */

function healthItem({ icon, name, sub, status, tone, detail, pct }) {
  const width = Math.max(0, Math.min(100, Math.round(num(pct))));
  return `
    <div class="oc-hi">
      <span class="oc-hi-ico">${icon}</span>
      <div class="oc-hi-name">${escapeHtml(name)}</div>
      <div class="oc-hi-sub">${escapeHtml(sub)}</div>
      <div class="oc-hi-status ${tone}"><i class="oc-dot"></i>${escapeHtml(status)}</div>
      <div class="oc-hi-detail">${escapeHtml(detail)}</div>
      <div class="oc-meter ${tone}"><i style="width:${width}%"></i></div>
    </div>`;
}

// health: null (sedang memuat) | { error } | respons /api/health
export function renderHealth(el, badgeEl, health) {
  if (!health) {
    el.innerHTML = empty("Memeriksa sistem...");
    badgeEl.className = "oc-badge";
    badgeEl.textContent = "Memeriksa";
    return;
  }
  if (health.error) {
    el.innerHTML = empty(health.error);
    badgeEl.className = "oc-badge warn";
    badgeEl.textContent = "Tidak tersedia";
    return;
  }

  const items = [];
  const tones = [];

  // Trelons (perkiraan dari counter harian)
  const tr = health.trelons || {};
  if (tr.ok) {
    const left = num(tr.left_percent);
    const tone = left > 25 ? "ok" : left > 0 ? "warn" : "bad";
    tones.push(tone);
    items.push(
      healthItem({
        icon: ICON.spark,
        name: "Trelons AI",
        sub: "(Chat)",
        status: tone === "ok" ? "Aktif" : tone === "warn" ? "Menipis" : "Habis",
        tone,
        detail: `Sisa: ${left}%`,
        pct: left
      })
    );
  } else {
    items.push(
      healthItem({
        icon: ICON.spark,
        name: "Trelons AI",
        sub: "(Chat)",
        status: "Belum ada data",
        tone: "idle",
        detail: "Jalankan SQL",
        pct: 0
      })
    );
  }

  // GitHub API
  const gh = health.github || {};
  if (gh.ok) {
    const ratio = gh.limit ? gh.remaining / gh.limit : 0;
    const tone = gh.remaining <= 0 ? "bad" : ratio > 0.2 ? "ok" : "warn";
    tones.push(tone);
    items.push(
      healthItem({
        icon: ICON.github,
        name: "GitHub",
        sub: "(Limit)",
        status: tone === "ok" ? "Aman" : tone === "warn" ? "Menipis" : "Habis",
        tone,
        detail: `${fmtNum(gh.remaining)}/${fmtNum(gh.limit)} per jam`,
        pct: ratio * 100
      })
    );
  } else {
    tones.push("warn");
    items.push(
      healthItem({ icon: ICON.github, name: "GitHub", sub: "(Limit)", status: "Gagal dicek", tone: "warn", detail: "—", pct: 0 })
    );
  }

  // Supabase
  const sb = health.supabase || {};
  if (sb.ok) {
    tones.push("ok");
    items.push(
      healthItem({
        icon: ICON.db,
        name: "Database",
        sub: "(Supabase)",
        status: "Terhubung",
        tone: "ok",
        detail: `${num(sb.ms)}ms`,
        pct: 100 - Math.min(num(sb.ms), 1000) / 12.5
      })
    );
  } else {
    tones.push("bad");
    items.push(
      healthItem({ icon: ICON.db, name: "Database", sub: "(Supabase)", status: "Terputus", tone: "bad", detail: "—", pct: 0 })
    );
  }

  el.innerHTML = items.join("");
  const worst = tones.includes("bad") ? "bad" : tones.includes("warn") ? "warn" : "ok";
  badgeEl.className = `oc-badge ${worst}`;
  badgeEl.textContent = worst === "ok" ? "Semua Normal ✓" : worst === "warn" ? "Perlu dicek" : "Ada masalah";
}

/* ================= TREN & SUMBER PENGUNJUNG ================= */

export function renderTrend(el, stats) {
  const vals = stats.series.map((d) => d.visitors);
  const max = Math.max(...vals, 1);
  el.innerHTML = stats.series
    .map((d, i) => {
      const last = i === stats.series.length - 1;
      const h = d.visitors ? Math.max(8, Math.round((d.visitors / max) * 100)) : 3;
      return `
      <div class="oc-bar${last ? " is-last" : ""}" title="${escapeHtml(d.day)}: ${d.visitors} pengunjung, ${d.github_clicks} klik GitHub">
        <div class="oc-bar-track">
          <i style="height:${h}%"></i>
        </div>
        <span>${escapeHtml(dayLabel(d.day, i))}</span>
        <strong class="oc-bar-n">${escapeHtml(fmtNum(d.visitors))}</strong>
      </div>`;
    })
    .join("");
}

const SOURCE_NAMES = {
  tiktok: "TikTok", google: "Google", whatsapp: "WhatsApp", direct: "Direct", instagram: "Instagram",
  facebook: "Facebook", youtube: "YouTube", x: "X", telegram: "Telegram", github: "GitHub",
  discord: "Discord", reddit: "Reddit", "search-lain": "Mesin cari lain"
};
const prettySource = (s) => SOURCE_NAMES[s] || s.charAt(0).toUpperCase() + s.slice(1);

export function renderSources(el, stats) {
  const total = stats.sources.reduce((n, s) => n + s.count, 0);
  if (!total) {
    el.innerHTML = empty();
    return;
  }
  // 3 sumber teratas + sisanya digabung jadi "Lainnya"
  const top = stats.sources.slice(0, 3);
  const rest = stats.sources.slice(3).reduce((n, s) => n + s.count, 0);
  const rows = top.map((s) => ({ label: prettySource(s.source), count: s.count }));
  if (rest > 0) rows.push({ label: "Lainnya", count: rest });

  let acc = 0;
  const stops = rows.map((r, i) => {
    const from = (acc / total) * 100;
    acc += r.count;
    return `var(--oc-c${i + 1}) ${from.toFixed(2)}% ${((acc / total) * 100).toFixed(2)}%`;
  });

  el.innerHTML = `
    <div class="oc-donut" style="background:conic-gradient(${stops.join(",")})" role="img" aria-label="Sumber pengunjung"></div>
    <ul class="oc-legend">
      ${rows
        .map(
          (r, i) => `<li><i class="oc-lg-dot" style="background:var(--oc-c${i + 1})"></i><span>${escapeHtml(r.label)}</span><b>${Math.round((r.count / total) * 100)}%</b></li>`
        )
        .join("")}
    </ul>`;
}

/* ================= DAFTAR: POPULER & TANPA HASIL ================= */

// fallbackRepos: repo dari katalog (dipakai kalau belum ada data klik 7 hari)
export function renderPopular(el, captionEl, stats, fallbackRepos) {
  let rows;
  let unit;
  if (stats.popular.length) {
    rows = stats.popular.slice(0, 3).map((p) => ({ name: p.name, n: p.clicks }));
    unit = "klik";
    captionEl.textContent = "(7 Hari)";
  } else {
    rows = [...fallbackRepos]
      .filter((r) => num(r.clone_count) > 0)
      .sort((a, b) => num(b.clone_count) - num(a.clone_count))
      .slice(0, 3)
      .map((r) => ({ name: `${r.owner}/${r.name}`, n: num(r.clone_count) }));
    unit = "clone";
    captionEl.textContent = rows.length ? "(Total Clone)" : "(7 Hari)";
  }
  if (!rows.length) {
    el.innerHTML = empty();
    return;
  }
  el.innerHTML = rows
    .map(
      (r, i) => `<li class="oc-row"><span class="oc-rank">${i + 1}</span><span class="oc-row-name">${escapeHtml(r.name)}</span><b class="oc-row-n">${fmtNum(r.n)} ${unit}</b></li>`
    )
    .join("");
}

export function renderNoResults(el, stats) {
  if (!stats.noResults.length) {
    el.innerHTML = empty();
    return;
  }
  el.innerHTML = stats.noResults
    .slice(0, 4)
    .map((q) => `<li class="oc-row"><span class="oc-chip">${escapeHtml(q.query)}</span><b class="oc-row-n">${fmtNum(q.count)}x</b></li>`)
    .join("");
}

/* ================= AKTIVITAS TERBARU ================= */

function prettyDetail(ev) {
  if (ev.event_type === "click_github") return ev.detail.split("|")[1] || ev.detail;
  return ev.detail || "-";
}

export function renderActivity(listEl, summaryEl, stats) {
  const t = stats.today;
  summaryEl.textContent =
    `Hari ini: ${fmtNum(t.page_views)} page view · ${fmtNum(t.clones)} git clone · ${fmtNum(t.trelons_chats)} chat Trelons`;

  if (!stats.recent.length) {
    listEl.innerHTML = empty();
    return;
  }
  listEl.innerHTML = stats.recent
    .map((ev) => {
      const time = ev.created_at
        ? new Date(ev.created_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })
        : "";
      return `
      <div class="log-item">
        <span class="log-badge ${escapeHtml(ev.event_type.replace(/[^\w-]/g, ""))}">${escapeHtml(ev.event_type)}</span>
        <span class="log-detail">${escapeHtml(prettyDetail(ev))}</span>
        <span class="log-time">${escapeHtml(time)}</span>
      </div>`;
    })
    .join("");
}

export { ICON as OC_ICON };
