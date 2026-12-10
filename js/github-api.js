// js/github-api.js
// Penghubung langsung ke GitHub REST API (Single Repo & Live Search)

const CATEGORY_QUERY_MAP = {
  "All Vault": "",
  "Pinned": "stars:>5000",
  "UI Components": "topic:ui-components OR topic:tailwindcss OR topic:shadcn",
  "Free APIs": "topic:public-apis OR topic:free-api OR \"free api\"",
  "Learning Roadmap": "topic:roadmap OR topic:awesome OR \"learning roadmap\"",
  "Dev Tools": "topic:developer-tools OR topic:cli OR topic:devtools"
};

function formatStars(count) {
  if (!count && count !== 0) return "0";
  if (count >= 1000) {
    return `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k+`;
  }
  return String(count);
}

export async function fetchGitHubRepoDetails(repoUrl) {
  const match = repoUrl.trim().match(/github\.com\/([^\/]+)\/([^\/?#]+)/i);
  if (!match) {
    throw new Error("Format URL GitHub tidak valid. Contoh: https://github.com/owner/repo");
  }

  const owner = match[1];
  const repo = match[2].replace(/\.git$/, "");

  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: { Accept: "application/vnd.github.v3+json" }
  });

  if (!res.ok) {
    if (res.status === 404) throw new Error("Repository tidak ditemukan atau bersifat Private.");
    if (res.status === 403) throw new Error("Limit akses GitHub API sementara tercapai. Coba 1 menit lagi.");
    throw new Error(`Gagal mengambil data dari GitHub (${res.status}).`);
  }

  const data = await res.json();
  return {
    name: data.name,
    owner: data.owner?.login || owner,
    url: data.html_url,
    language: data.language || "Code",
    stars: formatStars(data.stargazers_count),
    description: data.description || "Tidak ada deskripsi pada repository GitHub ini."
  };
}

export async function searchGitHubRepos(keyword = "", category = "All Vault", perPage = 18) {
  const cleanKeyword = keyword.trim();
  const categoryFilter = CATEGORY_QUERY_MAP[category] || "";

  let queryParts = [];
  if (cleanKeyword) queryParts.push(cleanKeyword);
  if (categoryFilter) queryParts.push(categoryFilter);

  // Jika tidak ada keyword tapi user klik kategori tertentu di mode GitHub Search
  if (queryParts.length === 0) {
    queryParts.push("stars:>1000");
  }

  const fullQuery = encodeURIComponent(queryParts.join(" "));
  const endpoint = `https://api.github.com/search/repositories?q=${fullQuery}&sort=stars&order=desc&per_page=${perPage}`;

  const res = await fetch(endpoint, {
    headers: { Accept: "application/vnd.github.v3+json" }
  });

  if (!res.ok) {
    if (res.status === 403) {
      throw new Error("Batas pencarian GitHub API (10x/menit) tercapai. Tunggu sebentar lalu coba lagi.");
    }
    throw new Error(`Pencarian GitHub gagal (${res.status}).`);
  }

  const data = await res.json();
  const items = Array.isArray(data.items) ? data.items : [];

  return {
    totalCount: data.total_count || items.length,
    repos: items.map((item) => ({
      id: `gh-${item.id}`,
      is_github_live: true,
      name: item.name,
      owner: item.owner?.login || "github",
      url: item.html_url,
      category: category !== "All Vault" && category !== "Pinned" ? category : (item.language || "GitHub Live"),
      language: item.language || "Code",
      stars: formatStars(item.stargazers_count),
      description: item.description || "Tidak ada deskripsi pada repository ini.",
      notes: "",
      is_pinned: false,
      clone_count: 0
    }))
  };
}
