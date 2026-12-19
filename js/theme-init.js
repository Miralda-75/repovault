// Terapkan tema tersimpan sebelum halaman digambar (mencegah kedip terang/gelap)
(function () {
  try {
    var t = localStorage.getItem("rv_theme");
    if (t === "light" || t === "dark") {
      document.documentElement.setAttribute("data-theme", t);
    }
  } catch (e) {}
})();
