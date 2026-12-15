function hasEnglish(value) {
  return /[a-z]/i.test(value);
}

function dismissTranslation() {
  window.dismissPinTranslation?.();
  const box = document.querySelector(".translation");
  if (!box) return;
  box.remove();
  if (main.classList.contains("pin-translation")) act("close");
}

function translationKey(e) {
  const box = document.querySelector(".translation");
  if (!box) return false;
  if (e.key === "Escape") {
    e.preventDefault();
    dismissTranslation();
    return true;
  }
  if (e.ctrlKey || e.metaKey) {
    return e.key.toLowerCase() === "c" && !getSelection().isCollapsed &&
      box.contains(getSelection().anchorNode);
  }
  return e.key === "Enter" || e.code === "Space";
}

function part(parent, tag, text = "", cls = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = cls;
  parent.append(element);
  return element;
}

async function translateSelection(text, anchor) {
  if (!hasEnglish(text)) return;
  const rect = anchor?.getBoundingClientRect();
  if (!rect) main.replaceChildren();
  else dismissTranslation();
  const box = part(main, "div", "", "translation");
  box.onwheel = box.oncontextmenu = box.onpointerdown = (e) => e.stopPropagation();
  const heading = part(box, "div", "", "translation-heading");
  const title = part(heading, "span", t("translationPair"));
  button(heading, "×", dismissTranslation).ariaLabel = t("closeTranslation");
  part(box, "div", text, "source-text").lang = "en";
  const result = part(box, "div", t("translating"), "translated-text");
  result.setAttribute("role", "status");
  const actions = part(box, "div", "", "translation-actions");
  let sizing = Promise.resolve();
  function position() {
    const { offsetWidth: w, offsetHeight: h } = box;
    if (!rect) {
      sizing = sizing.then(() => {
        if (box.isConnected) return act("translation_height", box.offsetHeight);
      }).catch((err) => notice(err));
      return;
    }
    const top = rect.bottom + h + 6 <= innerHeight ? rect.bottom + 6 : rect.top - h - 6;
    box.style.left = Math.max(4, Math.min(rect.right - w, innerWidth - w - 4)) + "px";
    box.style.top = Math.max(4, Math.min(top, innerHeight - h - 4)) + "px";
  }
  position();
  try {
    const data = await act("translate", text);
    if (!box.isConnected) return;
    if (data.dictionary) {
      title.textContent = t("localDictionary");
      if (data.phonetic) title.textContent += "  /" + data.phonetic + "/";
    }
    result.lang = "zh-Hans";
    const [first, ...rest] = data.text.split("\n");
    const expandable = data.dictionary && rest.length;
    result.textContent = expandable ? first : data.text;
    let details;
    if (expandable) {
      details = part(box, "details");
      part(details, "summary", t("moreDefinitions"));
      part(details, "div", rest.join("\n"), "translated-text").lang = "zh-Hans";
      details.ontoggle = position;
      box.append(actions);
    }
    button(actions, t("copyTranslation"), async () => {
      await act("text", details && !details.open ? first : data.text);
      notice(t("translationCopied"));
    }, "primary");
  } catch (error) {
    if (!box.isConnected) return;
    result.textContent = t(error);
    if (!["translateLong", "macOld", "modelMissing", "modelCorrupt"].includes(error))
      button(actions, t("retryTranslation"), () => translateSelection(text, anchor));
  }
  position();
}

// Keep download initiation separate from status checks and window lifecycle.
async function translationSettings(area, platform, request = act) {
  const win = platform === "windows";
  const pane = part(area, "div", "", "translation-settings");
  part(pane, "b", t("translationPair"));
  const words = part(pane, "section");
  part(words, "span", t("localDictionary") + " · ECDICT");
  part(words, "span", t("builtIn"));
  const model = part(pane, "section");
  part(model, "span", win ? "HY-MT1.5-1.8B · Q4_K_M" : t("appleTranslation"));
  const status = part(model, "span", t("checkingModel"));
  status.setAttribute("role", "status");
  const progress = part(model, "progress");
  progress.max = 100;
  progress.hidden = true;
  const controls = part(pane, "div", "", "model-controls");
  controls.hidden = true;
  let download, epoch = 0;
  if (win) {
    part(controls, "p", t("downloadSize"));
    const terms = part(controls, "label");
    const agree = part(terms, "input");
    agree.type = "checkbox";
    part(terms, "span", t("modelTerms"));
    download = button(controls, t("downloadModel"), async () => {
      if (!agree.checked || download.disabled) return;
      download.disabled = true;
      controls.hidden = true;
      status.textContent = t("downloading");
      const token = ++epoch;
      const timer = setInterval(() => {
        if (pane.isConnected) refresh(token);
        else clearInterval(timer);
      }, 750);
      try {
        show(await request("download_model", true));
      } catch (error) {
        show({status: error});
      } finally {
        ++epoch;
        clearInterval(timer);
      }
    }, "primary");
    download.disabled = true;
    agree.onchange = () => (download.disabled = !agree.checked);
  }
  part(pane, "p", t("translationPrivacy"));
  function show({status: key, percent}) {
    const busy = key === "downloading" || key === "verifying";
    status.textContent = t(key === "modelMissing" ? "modelAbsent" : key) + (key === "downloading" ? " " + (percent || 0) + "%" : "");
    progress.hidden = !busy;
    progress.value = percent || 0;
    controls.hidden = !win || busy || key === "ready";
    if (!controls.hidden) {
      download.disabled = !controls.querySelector("input").checked;
      download.textContent = t(key === "downloadFailed" || key === "modelCorrupt"
        ? "retryTranslation" : "downloadModel");
    }
    return busy;
  }
  async function refresh(token = epoch) {
    if (!pane.isConnected) return;
    try {
      const data = await request("translation_state");
      if (token !== epoch || !pane.isConnected) return;
      if (show(data) && token === 0) setTimeout(() => refresh(token), 750);
    } catch {
      if (token === epoch) show({ status: "engineError" });
    }
  }
  await refresh();
}

addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".translation")) dismissTranslation();
}, true);
addEventListener("resize", () => {
  if (main.classList.contains("capture")) dismissTranslation();
});
