// Original 24px line icons. Keep labels available to keyboards and screen readers.
const symbols = {
  "□": ["toolRect", "M4 5h16v14H4z"],
  "○": ["toolEllipse", "M21 12a9 7 0 1 1-18 0 9 7 0 1 1 18 0"],
  "↗": ["toolArrow", "M4 20 19 5M7 5h12v12"],
  "①": ["toolStep", "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M10 10l2-2v8m-2 0h4"],
  T: ["toolText", "M4 8V5h16v3M12 5v14m-4 0h8"],
  "▧": [
    "toolMosaic",
    "M3 3h6v6H3zM15 3h6v6h-6zM9 9h6v6H9zM3 15h6v6H3zM15 15h6v6h-6z",
  ],
  "■": ["toolMask", "M3 5h18v14H3z"],
  "↶": ["toolUndo", "M9 4 3 10l6 6M4 10h10q7 0 7 9"],
  "↷": ["toolRedo", "M15 4l6 6-6 6m5-6H10q-7 0-7 9"],
  OCR: [
    "toolOcr",
    "M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M8 8h8m-4 0v8m-2 0h4",
  ],
  scroll: ["toolScroll", "M5 9V3h14v6M5 15v6h14v-6M12 7v10m-3-3 3 3 3-3"],
  pin: ["toolPin", "M14 3l7 7-4 1-4 4-1 5-8-8 5-1 4-4zM8 16l-5 5"],
  save: ["toolSave", "M5 3h12l4 4v14H3V3zM8 3v6h8V3M7 21v-7h10v7"],
  copy: ["toolCopy", "M9 8h12v13H9zM15 5V3H3v13h3"],
  area: ["translateArea", "M2 6V2h4M18 2h4v4M2 18v4h4M22 18v4h-4M5 7h10M10 5v2M7 10l5 5M13 7c-1 5-4 7-8 9M12 19l4-10 4 10m-6-3h4"],
  translate: ["toolTranslate", "M2 5h12M8 2v3M4 8l7 7M12 5C11 10 7 14 3 16M12 21l5-12 5 12M14 17h6"],
  textCopy: ["toolTextCopy", "M3 5h12M3 10h8M3 15h5M13 13h8m-4 0v8"],
  remove: ["toolRemove", "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"],
  edit: ["toolEdit", "M4 15 16 3l5 5-12 12-6 1zM13 6l5 5"],
  down: ["toolMore", "M6 9l6 6 6-6"],
  plus: ["toolZoomIn", "M5 12h14M12 5v14"],
  minus: ["toolZoomOut", "M5 12h14"],
};
function setIcon(b, id, label = t(symbols[id][0])) {
  b.dataset.icon = id;
  b.title = b.ariaLabel = label;
  b.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="' +
    (id === "■" || id === "▧" ? "currentColor" : "none") +
    '" stroke="currentColor" stroke-width="' +
    (id === "▧" ? 0.35 : 1.85) +
    '" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    symbols[id][1] +
    '"/></svg>';
}
function icon(parent, id, fn, cls = "") {
  const b = button(parent, "", fn, "icon " + cls);
  setIcon(b, id);
  return b;
}
function toolGroup(parent, ids, title, choose) {
  const split = document.createElement("div");
  split.className = "split";
  parent.append(split);
  const primary = icon(split, ids[0], () => {
    close();
    choose(primary.dataset.icon);
  });
  const more = icon(split, "down", () => {
    if (!menu.hidden) {
      close();
      return;
    }
    document.dispatchEvent(new Event("dismissTools"));
    menu.hidden = false;
    more.setAttribute("aria-expanded", "true");
    const r = split.getBoundingClientRect();
    menu.style.left =
      clamp(r.left, 4, innerWidth - menu.offsetWidth - 4) + "px";
    menu.style.top =
      (r.bottom + menu.offsetHeight + 10 < innerHeight
        ? r.bottom + 6
        : r.top - menu.offsetHeight - 6) + "px";
  });
  more.title = more.ariaLabel = title;
  more.setAttribute("aria-haspopup", "true");
  const menu = document.createElement("div");
  menu.className = "panel choices";
  main.append(menu);
  function close() {
    menu.hidden = true;
    more.setAttribute("aria-expanded", "false");
  }
  close();
  ids.forEach((id) => {
    const option = icon(menu, id, () => {
      close();
      setIcon(primary, id);
      choose(id, true);
    });
    option.append(t(symbols[id][0]));
  });
  document.addEventListener("dismissTools", close);
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!menu.contains(e.target) && !split.contains(e.target)) close();
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (!menu.hidden && e.key === "Escape") {
        close();
        more.focus();
        e.stopPropagation();
      }
    },
    true,
  );
  window.addEventListener("resize", close);
}
