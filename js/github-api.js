export async function fetchGitHubRepoInfo(repoUrl) {
  try {
    const cleanUrl = repoUrl.trim().replace(/\/+$/, "");
    const match = cleanUrl.match(/github\.com\/([^\/]+)\/([^\/]+)/i);

    if (!match) {
      throw new Error("Format URL tidak valid. Gunakan format: https://github.com/owner/repo");
    }

    const owner = match[1];
    const repo = match[2].replace(/\.git$/, "");

    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: {
        "Accept": "application/vnd.github.v3+json"
      }
    });

    if (!response.ok) {
      if (response.status === 404) {
        throw new Error("Repository tidak ditemukan atau bersifat private di GitHub.");
      }
      throw new Error("Gagal mengambil data dari GitHub API.");
    }

    const data = await response.json();

    return {
      name: data.name,
      owner: data.owner.login,
      description: data.description || "Tidak ada deskripsi di repository GitHub ini.",
      language: data.language || "Markdown",
      stars: formatStars(data.stargazers_count),
      url: data.html_url
    };
  } catch (error) {
    throw error;
  }
}

// ==== Pencarian live ke GitHub Search API ====
const searchCache = new Map(); // cache biar hemat rate limit (10 req/menit tanpa token)

export async function searchGitHubRepos({ keyword = "", topic = "", signal } = {}) {
  let q = keyword.trim();
  const topicClean = topic.trim().toLowerCase().replace(/\s+/g, "-");

  // Dukung ketikan "owner/nama" -> cari nama repo milik owner tsb
  if (q.includes("/")) {
    const [owner, name] = q.split("/");
    q = [name ? `${name} in:name` : "", owner ? `user:${owner}` : ""].filter(Boolean).join(" ");
  }
  if (topicClean) q += ` topic:${topicClean}`;
  q = q.trim();
  if (!q) return [];

  if (searchCache.has(q)) return searchCache.get(q);

  const response = await fetch(
    `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=12`,
    { headers: { "Accept": "application/vnd.github+json" }, signal }
  );

  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      throw new Error("Limit pencarian GitHub tercapai. Coba lagi sekitar 1 menit.");
    }
    if (response.status === 422) {
      throw new Error("Kata kunci tidak valid untuk pencarian GitHub.");
    }
    throw new Error("Gagal mencari di GitHub (" + response.status + ").");
  }

  const data = await response.json();
  const results = data.items.map((item) => ({
    name: item.name,
    owner: item.owner.login,
    description: item.description || "Tidak ada deskripsi di repository GitHub ini.",
    language: item.language || "Markdown",
    stars: formatStars(item.stargazers_count),
    url: item.html_url
  }));

  searchCache.set(q, results);
  return results;
}

function formatStars(count) {
  if (count >= 1000) {
    return (count / 1000).toFixed(1).replace(/\.0$/, "") + "k+";
  }
  return String(count);
}