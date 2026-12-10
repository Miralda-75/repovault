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

function formatStars(count) {
  if (count >= 1000) {
    return (count / 1000).toFixed(1).replace(/\.0$/, "") + "k+";
  }
  return String(count);
}