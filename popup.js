// X to Markdown - popup script

const $ = (sel) => document.querySelector(sel);
const out = $("#output");
const statusEl = $("#status");
const btnExtract = $("#extract");
const btnCopy = $("#copy");
const btnDownload = $("#download");
const countEl = $("#count");

let currentFilename = "x-post.md";

function setStatus(msg, kind = "") {
  statusEl.className = "status" + (kind ? " " + kind : "");
  statusEl.innerHTML = msg;
}

function getMode() {
  const r = document.querySelector('input[name="mode"]:checked');
  return r ? r.value : "thread";
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isXUrl(url) {
  return /^https?:\/\/(?:mobile\.)?(?:x|twitter)\.com\//i.test(url || "");
}

async function ensureContentScript(tabId) {
  // Try a ping; if it fails, inject the script manually (e.g. the tab was opened
  // before the extension was installed).
  try {
    await new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tabId, { type: "X2MD_PING" }, () => {
        if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
        else resolve();
      });
      // short timeout so a missing listener still triggers fallback
      setTimeout(() => reject(new Error("no-listener")), 200);
    });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content.js"]
    });
  }
}

btnExtract.addEventListener("click", async () => {
  btnExtract.disabled = true;
  setStatus("Extrayendo…");
  try {
    const tab = await getActiveTab();
    if (!tab || !isXUrl(tab.url)) {
      setStatus("Abre una pestaña de <b>x.com</b> o <b>twitter.com</b>.", "warn");
      btnExtract.disabled = false;
      return;
    }

    await ensureContentScript(tab.id);

    chrome.tabs.sendMessage(
      tab.id,
      { type: "X2MD_EXTRACT", mode: getMode() },
      (resp) => {
        btnExtract.disabled = false;
        if (chrome.runtime.lastError) {
          setStatus("Error: " + chrome.runtime.lastError.message, "error");
          return;
        }
        if (!resp || !resp.ok) {
          setStatus("No se pudo extraer: " + ((resp && resp.error) || "respuesta vacía"), "error");
          return;
        }
        if (!resp.markdown) {
          setStatus("No se encontró ningún post visible. Desplázate un poco y prueba de nuevo.", "warn");
          return;
        }
        out.value = resp.markdown;
        currentFilename = resp.filename || "x-post.md";
        btnCopy.disabled = false;
        btnDownload.disabled = false;
        const kindLabel =
          resp.kind === "article" ? "artículo" :
          resp.kind === "thread"  ? `hilo (${resp.count} tweets)` :
          resp.kind === "tweet"   ? "post" :
          `${resp.count} elementos`;
        setStatus(`Listo: ${kindLabel} · <code>${currentFilename}</code>`, "ok");
        countEl.textContent = `${out.value.length} caracteres`;
      }
    );
  } catch (err) {
    btnExtract.disabled = false;
    setStatus("Error: " + (err.message || err), "error");
  }
});

btnCopy.addEventListener("click", async () => {
  if (!out.value) return;
  try {
    await navigator.clipboard.writeText(out.value);
    setStatus("Copiado al portapapeles.", "ok");
  } catch {
    // fallback
    out.select();
    document.execCommand("copy");
    setStatus("Copiado al portapapeles.", "ok");
  }
});

btnDownload.addEventListener("click", async () => {
  if (!out.value) return;
  const blob = new Blob([out.value], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({
      url,
      filename: currentFilename,
      saveAs: true
    });
    setStatus("Descarga iniciada.", "ok");
  } catch (err) {
    setStatus("Error al descargar: " + (err.message || err), "error");
  } finally {
    // revoke after a moment
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
});

// Initial state check
(async () => {
  const tab = await getActiveTab();
  if (!isXUrl(tab?.url)) {
    setStatus("Abre un post, hilo o artículo en <b>x.com</b> y pulsa <b>Extraer</b>.", "warn");
  }
})();
