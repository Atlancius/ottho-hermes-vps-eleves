(function () {
  var t = "dark";
  try {
    var v = localStorage.getItem("cockpit-theme");
    if (v === "light" || v === "dark" || v === "auto") t = v;
  } catch (e) {}
  if (t === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
})();
