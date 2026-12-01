(function () {
  "use strict";

  const clientId = (function () {
    let id = sessionStorage.getItem("lecteurmd_cid");
    if (!id) {
      id = "c_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      sessionStorage.setItem("lecteurmd_cid", id);
    }
    return id;
  })();

  const state = {
    mode: "read", // "read" | "edit"
    currentPath: null,
    virtualName: null,
    content: "",
    mtime: "",
    dirty: false,
    history: [],
    settings: {
      zoom: 100,
      theme: "light",
      tocOpen: true,
      historyOpen: true,
      maxWidth: 0,
      lastFile: ""
    },
    headings: [],
    searchHits: [],
    searchIdx: -1,
    autoSaveTimer: null,
    settingsTimer: null,
    zoomPillTimer: null,
    toastTimer: null,
    isSaving: false
  };

  // DOM References
  const el = {
    body: document.body,
    btnHistory: document.getElementById("btn-history"),
    historyCount: document.getElementById("history-count"),
    btnToc: document.getElementById("btn-toc"),
    btnOpen: document.getElementById("btn-open"),
    btnNew: document.getElementById("btn-new"),
    btnRefresh: document.getElementById("btn-refresh"),
    docName: document.getElementById("doc-name"),
    docFolder: document.getElementById("doc-folder"),
    statusBadge: document.getElementById("status-badge"),
    btnZoomOut: document.getElementById("btn-zoom-out"),
    btnZoomReset: document.getElementById("btn-zoom-reset"),
    btnZoomIn: document.getElementById("btn-zoom-in"),
    btnModeToggle: document.getElementById("btn-mode-toggle"),
    btnSearch: document.getElementById("btn-search"),
    btnTheme: document.getElementById("btn-theme"),
    btnMenu: document.getElementById("btn-menu"),
    toolsMenu: document.getElementById("tools-menu"),
    actCopyRich: document.getElementById("act-copy-rich"),
    actPrint: document.getElementById("act-print"),
    actAssociate: document.getElementById("act-associate"),
    editorToolbar: document.getElementById("editor-toolbar"),
    searchBar: document.getElementById("search-bar"),
    searchInput: document.getElementById("search-input"),
    searchCount: document.getElementById("search-count"),
    searchPrev: document.getElementById("search-prev"),
    searchNext: document.getElementById("search-next"),
    searchClose: document.getElementById("search-close"),
    historyPanel: document.getElementById("history-panel"),
    btnCloseHistory: document.getElementById("btn-close-history"),
    historyFilter: document.getElementById("history-filter"),
    historyList: document.getElementById("history-list"),
    tocPanel: document.getElementById("toc-panel"),
    btnCloseToc: document.getElementById("btn-close-toc"),
    tocList: document.getElementById("toc-list"),
    readerView: document.getElementById("reader-view"),
    readerContent: document.getElementById("reader-content"),
    readerHint: document.getElementById("reader-hint"),
    emptyState: document.getElementById("empty-state"),
    emptyOpen: document.getElementById("empty-open"),
    emptyNew: document.getElementById("empty-new"),
    editorView: document.getElementById("editor-view"),
    editorTextarea: document.getElementById("editor-textarea"),
    zoomPill: document.getElementById("zoom-pill"),
    toast: document.getElementById("toast"),
    dropOverlay: document.getElementById("drop-overlay")
  };

  // API Helper
  async function apiGet(url) {
    const res = await fetch(url, { cache: "no-store" });
    return await res.json();
  }

  async function apiPost(url, data) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(data || {})
    });
    return await res.json();
  }

  function toBase64Url(str) {
    const bytes = new TextEncoder().encode(str || "");
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function showToast(msg, ms) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      el.toast.classList.add("hidden");
    }, ms || 2600);
  }

  // Settings & Appearance
  function applySettings() {
    const s = state.settings;
    document.documentElement.setAttribute("data-theme", s.theme === "dark" ? "dark" : "light");
    el.btnTheme.textContent = s.theme === "dark" ? "☀" : "☾";
    el.btnTheme.title = s.theme === "dark" ? "Passer en thème clair" : "Passer en thème sombre";

    const zoom = Math.max(50, Math.min(250, Number(s.zoom) || 100));
    s.zoom = zoom;
    document.documentElement.style.setProperty("--doc-zoom", String(zoom / 100));
    el.btnZoomReset.textContent = zoom + "%";

    const rawMw = Number(s.maxWidth);
    const mw = isNaN(rawMw) || rawMw <= 0 ? 0 : Math.max(560, Math.min(2400, rawMw));
    s.maxWidth = mw;
    if (mw <= 0) {
      document.documentElement.style.setProperty("--doc-max-width", "100%");
    } else {
      document.documentElement.style.setProperty("--doc-max-width", "calc(" + mw + "px * max(1, var(--doc-zoom) * 0.92))");
    }
    document.querySelectorAll(".width-btn").forEach(function (btn) {
      btn.classList.toggle("active", Number(btn.getAttribute("data-width")) === mw);
    });

    el.historyPanel.classList.toggle("hidden", !s.historyOpen);
    el.btnHistory.classList.toggle("active", !!s.historyOpen);

    el.tocPanel.classList.toggle("hidden", !s.tocOpen);
    el.btnToc.classList.toggle("active", !!s.tocOpen);
  }

  function saveSettingsDebounced() {
    clearTimeout(state.settingsTimer);
    state.settingsTimer = setTimeout(function () {
      apiPost("/api/settings", {
        zoom: state.settings.zoom,
        theme: state.settings.theme,
        tocOpen: state.settings.tocOpen,
        historyOpen: state.settings.historyOpen,
        maxWidth: state.settings.maxWidth
      }).catch(function () {});
    }, 250);
  }

  function setZoom(newZoom, showPill) {
    const clamped = Math.max(50, Math.min(250, Math.round(newZoom / 5) * 5));
    if (clamped === state.settings.zoom && !showPill) return;
    state.settings.zoom = clamped;
    applySettings();
    saveSettingsDebounced();

    if (showPill) {
      el.zoomPill.textContent = "Zoom : " + clamped + "%";
      el.zoomPill.classList.remove("hidden");
      clearTimeout(state.zoomPillTimer);
      state.zoomPillTimer = setTimeout(function () {
        el.zoomPill.classList.add("hidden");
      }, 950);
    }
  }

  // Ctrl + Wheel Zoom
  window.addEventListener("wheel", function (e) {
    if (e.ctrlKey) {
      e.preventDefault();
      const step = e.deltaY < 0 ? 10 : -10;
      setZoom(state.settings.zoom + step, true);
    }
  }, { passive: false });

  // File Operations
  async function openFile(filePath, preserveMode) {
    if (!filePath) return;
    if (state.dirty && state.currentPath) {
      await saveCurrentFile(true);
    }
    try {
      const res = await apiPost("/api/file/read", { path: filePath });
      if (!res.ok) {
        showToast(res.error || "Impossible d'ouvrir le fichier");
        return;
      }
      state.currentPath = res.path;
      state.virtualName = null;
      state.content = res.content || "";
      state.mtime = res.mtime || "";
      state.dirty = false;
      if (Array.isArray(res.history)) {
        state.history = res.history;
      }
      renderHeader();
      renderHistory();
      renderMarkdown();
      if (!preserveMode && state.mode !== "read") {
        setModeUI("read");
      } else if (state.mode === "edit") {
        el.editorTextarea.value = state.content;
      }
      el.readerView.scrollTop = 0;
    } catch (err) {
      showToast("Erreur de lecture : " + err.message);
    }
  }

  async function refreshCurrentFile() {
    if (!state.currentPath) {
      showToast("Aucun fichier sur le disque à rafraîchir");
      return;
    }
    clearTimeout(state.autoSaveTimer);
    const prevReaderScroll = el.readerView.scrollTop;
    const prevEditorScroll = el.editorTextarea.scrollTop;
    try {
      const res = await apiPost("/api/file/read", { path: state.currentPath });
      if (!res.ok) {
        showToast(res.error || "Impossible de rafraîchir le fichier");
        return;
      }
      state.content = res.content || "";
      state.mtime = res.mtime || "";
      state.dirty = false;
      if (Array.isArray(res.history)) {
        state.history = res.history;
      }
      el.editorTextarea.value = state.content;
      renderHeader();
      renderHistory();
      renderMarkdown();
      el.readerView.scrollTop = prevReaderScroll;
      el.editorTextarea.scrollTop = prevEditorScroll;
      showToast("Document rafraîchi depuis le disque", 1600);
    } catch (err) {
      showToast("Erreur lors du rafraîchissement : " + err.message);
    }
  }

  async function saveCurrentFile(silent) {
    if (state.isSaving) return;
    if (!state.currentPath) {
      if (!silent) {
        await saveAsNewFile();
      }
      return;
    }
    state.isSaving = true;
    try {
      const res = await apiPost("/api/file/save", {
        path: state.currentPath,
        content: state.content
      });
      if (res.ok) {
        state.mtime = res.mtime || state.mtime;
        state.dirty = false;
        if (Array.isArray(res.history)) {
          state.history = res.history;
          renderHistory();
        }
        renderHeader();
        if (!silent) {
          showToast("Document enregistré", 1400);
        }
      } else {
        showToast(res.error || "Erreur d'enregistrement");
      }
    } catch (err) {
      showToast("Erreur d'enregistrement : " + err.message);
    } finally {
      state.isSaving = false;
    }
  }

  async function saveAsNewFile() {
    const res = await apiPost("/api/dialog/new", {
      initialDir: state.currentPath ? getDirName(state.currentPath) : "",
      suggestedName: state.virtualName || "Nouveau_document.md",
      content: state.content || "# Nouveau document\n\n"
    });
    if (res && res.ok && res.path) {
      await openFile(res.path, true);
      showToast("Fichier enregistré sur le disque", 1800);
    }
  }

  function getDirName(p) {
    if (!p) return "";
    const idx = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
    return idx > 0 ? p.slice(0, idx) : "";
  }

  async function triggerOpenDialog() {
    const res = await apiPost("/api/dialog/open", {
      initialDir: state.currentPath ? getDirName(state.currentPath) : ""
    });
    if (res && res.ok && res.path) {
      await openFile(res.path);
    }
  }

  async function triggerNewDialog() {
    if (state.dirty && state.currentPath) {
      await saveCurrentFile(true);
    }
    const res = await apiPost("/api/dialog/new", {
      initialDir: state.currentPath ? getDirName(state.currentPath) : "",
      suggestedName: "Nouveau_document.md"
    });
    if (res && res.ok && res.path) {
      await openFile(res.path);
      enterEditMode(2);
    }
  }

  // Header & Status
  function renderHeader() {
    const hasDoc = !!(state.currentPath || state.virtualName);
    const name = state.currentPath
      ? state.currentPath.split(/[\\/]/).pop()
      : (state.virtualName || "LecteurMD");
    const folder = state.currentPath
      ? getDirName(state.currentPath)
      : (state.virtualName ? "Fichier déposé (non enregistré sur disque)" : "");

    el.docName.textContent = name;
    el.docFolder.textContent = folder;
    el.docFolder.title = state.currentPath || "";
    document.title = (state.dirty ? "• " : "") + name + " — LecteurMD";

    el.emptyState.classList.toggle("hidden", hasDoc);
    el.readerContent.classList.toggle("hidden", !hasDoc);
    el.readerHint.classList.toggle("hidden", !hasDoc);

    if (state.mode === "read") {
      el.statusBadge.textContent = "Mode Lecture";
      el.statusBadge.className = "status-badge status-read";
    } else if (state.dirty) {
      el.statusBadge.textContent = "Mode Édition • Modifications…";
      el.statusBadge.className = "status-badge status-dirty";
    } else {
      el.statusBadge.textContent = "Mode Édition • Enregistré";
      el.statusBadge.className = "status-badge status-edit";
    }
  }

  function setModeUI(mode) {
    state.mode = mode;
    const isEdit = mode === "edit";
    el.body.classList.toggle("editing", isEdit);
    el.readerView.classList.toggle("hidden", isEdit);
    el.editorView.classList.toggle("hidden", !isEdit);
    el.editorToolbar.classList.toggle("hidden", !isEdit);

    if (isEdit) {
      el.btnModeToggle.textContent = "✓ Mode Lecture";
      el.btnModeToggle.className = "mode-btn mode-btn-edit";
      el.btnModeToggle.title = "Enregistrer et revenir en mode lecture (Échap ou Ctrl+E)";
    } else {
      el.btnModeToggle.textContent = "✎ Éditer";
      el.btnModeToggle.className = "mode-btn mode-btn-read";
      el.btnModeToggle.title = "Passer en mode édition (ou double-cliquez sur le texte / Ctrl+E)";
    }
    renderHeader();
  }

  // Mode Switching with Scroll / Line Sync
  function enterEditMode(targetLine) {
    if (!state.currentPath && !state.virtualName) return;
    if (state.mode === "edit") return;

    el.editorTextarea.value = state.content;
    setModeUI("edit");

    const lines = state.content.split(/\r?\n/);
    let lineIdx = typeof targetLine === "number" && targetLine >= 0
      ? Math.min(targetLine, Math.max(0, lines.length - 1))
      : estimateTopVisibleLineInReader();

    let offset = 0;
    for (let i = 0; i < lineIdx; i++) {
      offset += lines[i].length + 1;
    }

    el.editorTextarea.focus();
    el.editorTextarea.setSelectionRange(offset, offset);

    // Scroll textarea comfortably so the target line is clearly visible
    const totalLines = Math.max(1, lines.length);
    const ratio = lineIdx / totalLines;
    requestAnimationFrame(function () {
      const maxScroll = Math.max(0, el.editorTextarea.scrollHeight - el.editorTextarea.clientHeight);
      const targetScroll = Math.max(0, ratio * el.editorTextarea.scrollHeight - el.editorTextarea.clientHeight * 0.35);
      el.editorTextarea.scrollTop = Math.min(maxScroll, targetScroll);
    });
  }

  async function exitEditMode() {
    if (state.mode !== "edit") return;
    clearTimeout(state.autoSaveTimer);

    const pos = el.editorTextarea.selectionStart || 0;
    const textBefore = el.editorTextarea.value.slice(0, pos);
    const cursorLine = textBefore.split(/\r?\n/).length - 1;

    state.content = el.editorTextarea.value;
    if (state.dirty && state.currentPath) {
      await saveCurrentFile(true);
    }

    setModeUI("read");
    renderMarkdown();

    requestAnimationFrame(function () {
      scrollToReaderLine(cursorLine);
    });
  }

  function estimateTopVisibleLineInReader() {
    const viewTop = el.readerView.getBoundingClientRect().top + 40;
    const blocks = el.readerContent.querySelectorAll("[data-line]");
    for (let i = 0; i < blocks.length; i++) {
      const rect = blocks[i].getBoundingClientRect();
      if (rect.bottom >= viewTop) {
        return parseInt(blocks[i].getAttribute("data-line"), 10) || 0;
      }
    }
    return 0;
  }

  function scrollToReaderLine(targetLine) {
    const blocks = el.readerContent.querySelectorAll("[data-line]");
    if (!blocks.length) return;
    let best = blocks[0];
    let bestDiff = Infinity;
    for (let i = 0; i < blocks.length; i++) {
      const ln = parseInt(blocks[i].getAttribute("data-line"), 10);
      const diff = Math.abs(ln - targetLine);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = blocks[i];
      }
    }
    if (best) {
      const containerRect = el.readerView.getBoundingClientRect();
      const rect = best.getBoundingClientRect();
      const offset = rect.top - containerRect.top - el.readerView.clientHeight * 0.28;
      el.readerView.scrollTop = Math.max(0, el.readerView.scrollTop + offset);
    }
  }

  // Double-click in Reader -> Edit at clicked line
  el.readerContent.addEventListener("dblclick", function (e) {
    if (state.mode !== "read") return;
    if (e.target.closest("a, input, button, .copy-code-btn")) return;

    let line = 0;
    const block = e.target.closest("[data-line]");
    if (block) {
      line = parseInt(block.getAttribute("data-line"), 10) || 0;
    } else {
      // Find closest block vertically to click Y
      const blocks = el.readerContent.querySelectorAll("[data-line]");
      let minDist = Infinity;
      for (let i = 0; i < blocks.length; i++) {
        const r = blocks[i].getBoundingClientRect();
        const dist = e.clientY < r.top ? r.top - e.clientY : (e.clientY > r.bottom ? e.clientY - r.bottom : 0);
        if (dist < minDist) {
          minDist = dist;
          line = parseInt(blocks[i].getAttribute("data-line"), 10) || 0;
        }
      }
    }
    enterEditMode(line);
  });

  // Note: double-click in the Editor is left to the browser (word selection).
  // Returning to Reader mode is done only via the "Mode lecture" button.

  // Markdown Parser (GFM + data-line attributes + interactive checkboxes + local assets)
  function escHtml(s) {
    return (s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function slugify(text) {
    return (text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-") || "section";
  }

  function resolveAssetUrl(src) {
    if (/^(https?:|data:|blob:|\/api\/)/i.test(src)) return src;
    if (!state.currentPath) return src;
    return "/api/asset?base=" + toBase64Url(state.currentPath) + "&rel=" + encodeURIComponent(src);
  }

  function renderInline(raw) {
    if (!raw) return "";
    const cleanRaw = raw.replace(/<!--[\s\S]*?-->/g, "");
    const placeholders = [];
    function hold(html) {
      const idx = placeholders.length;
      placeholders.push(html);
      return "\u0000H" + idx + "\u0000";
    }

    // Inline code spans first
    let s = cleanRaw.replace(/`([^`]+)`/g, function (_, code) {
      return hold("<code>" + escHtml(code) + "</code>");
    });

    // Images ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, function (_, alt, src, title) {
      const resolved = resolveAssetUrl(src);
      const t = title ? ' title="' + escHtml(title) + '"' : "";
      return hold('<img src="' + escHtml(resolved) + '" alt="' + escHtml(alt) + '"' + t + ">");
    });

    // Links [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, function (_, label, href, title) {
      const t = title ? ' title="' + escHtml(title) + '"' : "";
      const isExt = /^(https?:|mailto:)/i.test(href);
      const attrs = isExt
        ? 'href="' + escHtml(href) + '" target="_blank" rel="noopener"'
        : 'href="' + escHtml(href) + '" data-local-href="' + escHtml(href) + '"';
      return hold("<a " + attrs + t + ">" + renderInlineNoHold(label) + "</a>");
    });

    // Autolinks https://...
    s = s.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, function (_, lead, url) {
      return lead + hold('<a href="' + escHtml(url) + '" target="_blank" rel="noopener">' + escHtml(url) + "</a>");
    });

    s = escHtml(s);
    s = applyTextStyles(s);

    // Restore placeholders
    s = s.replace(/\u0000H(\d+)\u0000/g, function (_, i) {
      return placeholders[Number(i)] || "";
    });
    return s;
  }

  function renderInlineNoHold(raw) {
    return applyTextStyles(escHtml(raw));
  }

  function applyTextStyles(s) {
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    s = s.replace(/(^|[^\*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, "$1<em>$2</em>");
    return s;
  }

  function parseTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map(function (c) { return c.trim(); });
  }

  function isTableSeparator(line) {
    const trimmed = line.trim();
    if (!trimmed.includes("-")) return false;
    return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed) ||
           /^\|(\s*:?-{2,}:?\s*\|)+$/.test(trimmed);
  }

  function parseAlignments(sepLine) {
    return parseTableRow(sepLine).map(function (cell) {
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      if (left && right) return "center";
      if (right) return "right";
      return "left";
    });
  }

  function parseMarkdown(text) {
    const lines = (text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const out = [];
    const headings = [];
    const usedIds = {};
    let i = 0;

    function nextId(base) {
      let id = slugify(base);
      if (usedIds[id]) {
        usedIds[id]++;
        id = id + "-" + usedIds[id];
      } else {
        usedIds[id] = 1;
      }
      return id;
    }

    while (i < lines.length) {
      const line = lines[i];

      // Empty line
      if (/^\s*$/.test(line)) {
        i++;
        continue;
      }

      // HTML comments <!-- ... -->
      if (/^\s*<!--/.test(line)) {
        if (/-->\s*$/.test(line)) {
          i++;
          continue;
        }
        i++;
        while (i < lines.length && !/-->/.test(lines[i])) {
          i++;
        }
        if (i < lines.length) i++;
        continue;
      }

      // Fenced Code Block
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        const lang = fenceMatch[2].trim();
        const startLine = i;
        i++;
        const codeLines = [];
        while (i < lines.length) {
          const closeRe = new RegExp("^\\s*" + fenceChar + "{" + fenceLen + ",}\\s*$");
          if (closeRe.test(lines[i])) {
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        const codeHtml = escHtml(codeLines.join("\n"));
        out.push(
          '<div class="code-block-wrap" data-line="' + startLine + '">' +
            '<button class="copy-code-btn" type="button">Copier</button>' +
            '<pre><code class="lang-' + escHtml(lang) + '">' + codeHtml + "</code></pre>" +
          "</div>"
        );
        continue;
      }

      // Heading
      const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const rawTitle = headingMatch[2].replace(/\s+#+\s*$/, "").trim();
        const id = nextId(rawTitle);
        headings.push({ level: level, text: rawTitle, id: id, line: i });
        out.push('<h' + level + ' id="' + id + '" data-line="' + i + '">' + renderInline(rawTitle) + "</h" + level + ">");
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})\s*$/.test(line)) {
        out.push('<hr data-line="' + i + '">');
        i++;
        continue;
      }

      // Blockquote
      if (/^\s*>/.test(line)) {
        const startLine = i;
        const quoteLines = [];
        while (i < lines.length && (/^\s*>/.test(lines[i]) || (!/^\s*$/.test(lines[i]) && quoteLines.length > 0 && !/^(#{1,6}\s|```|~~~|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])))) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        const inner = parseMarkdown(quoteLines.join("\n")).html;
        out.push('<blockquote data-line="' + startLine + '">' + inner + "</blockquote>");
        continue;
      }

      // Table
      if (i + 1 < lines.length && line.includes("|") && isTableSeparator(lines[i + 1])) {
        const startLine = i;
        const headers = parseTableRow(line);
        const aligns = parseAlignments(lines[i + 1]);
        i += 2;
        let html = '<table data-line="' + startLine + '"><thead><tr>';
        for (let c = 0; c < headers.length; c++) {
          const al = aligns[c] || "left";
          html += '<th style="text-align:' + al + '">' + renderInline(headers[c]) + "</th>";
        }
        html += "</tr></thead><tbody>";
        while (i < lines.length && lines[i].includes("|") && !/^\s*$/.test(lines[i])) {
          const cols = parseTableRow(lines[i]);
          html += '<tr data-line="' + i + '">';
          for (let c = 0; c < headers.length; c++) {
            const al = aligns[c] || "left";
            html += '<td style="text-align:' + al + '">' + renderInline(cols[c] || "") + "</td>";
          }
          html += "</tr>";
          i++;
        }
        html += "</tbody></table>";
        out.push(html);
        continue;
      }

      // Lists (unordered, ordered, task lists, nested by indent)
      const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
      if (listMatch) {
        const listResult = parseList(lines, i);
        out.push(listResult.html);
        i = listResult.nextIndex;
        continue;
      }

      // Paragraph
      const startLine = i;
      const paraLines = [];
      while (
        i < lines.length &&
        !/^\s*$/.test(lines[i]) &&
        !/^\s*<!--/.test(lines[i]) &&
        !/^(#{1,6}\s|```|~~~|\s*>|\s*((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})\s*$|\s*([-*+]|\d+\.)\s+)/.test(lines[i])
      ) {
        if (i + 1 < lines.length && lines[i].includes("|") && isTableSeparator(lines[i + 1])) {
          break;
        }
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length > 0) {
        out.push('<p data-line="' + startLine + '">' + paraLines.map(renderInline).join("<br>") + "</p>");
      } else {
        i++;
      }
    }

    return { html: out.join("\n"), headings: headings };
  }

  function parseList(lines, startIdx) {
    const firstMatch = lines[startIdx].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    const baseIndent = firstMatch[1].length;
    const isOrdered = /^\d+\./.test(firstMatch[2]);
    const tag = isOrdered ? "ol" : "ul";
    let html = '<' + tag + ' data-line="' + startIdx + '">';
    let i = startIdx;

    while (i < lines.length) {
      if (/^\s*$/.test(lines[i])) {
        // Look ahead to see if list continues at same/deeper indent
        let peek = i + 1;
        while (peek < lines.length && /^\s*$/.test(lines[peek])) peek++;
        if (peek < lines.length) {
          const pm = lines[peek].match(/^(\s*)([-*+]|\d+\.)\s+/);
          if (pm && pm[1].length >= baseIndent) {
            i = peek;
            continue;
          }
        }
        break;
      }

      const m = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
      if (!m) break;
      const indent = m[1].length;
      if (indent < baseIndent) break;

      if (indent > baseIndent) {
        // Nested list without parent? Just parse sub-list
        const sub = parseList(lines, i);
        html += sub.html;
        i = sub.nextIndex;
        continue;
      }

      const itemOrdered = /^\d+\./.test(m[2]);
      if (itemOrdered !== isOrdered && indent === baseIndent) break;

      const itemLine = i;
      let itemText = m[3];
      i++;

      // Continuation lines for this list item
      while (i < lines.length && !/^\s*$/.test(lines[i])) {
        const nextM = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+/);
        if (nextM) break;
        if (/^(#{1,6}\s|```|~~~|\s*>)/.test(lines[i])) break;
        itemText += " " + lines[i].trim();
        i++;
      }

      const taskMatch = itemText.match(/^\[([ xX])\]\s*(.*)$/);
      let liInner = "";
      let liClass = "";
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === "x";
        liClass = ' class="task-item' + (checked ? " task-done" : "") + '"';
        liInner =
          '<input type="checkbox" data-line="' + itemLine + '"' + (checked ? " checked" : "") + ">" +
          "<span>" + renderInline(taskMatch[2]) + "</span>";
      } else {
        liInner = renderInline(itemText);
      }

      // Check for nested sub-list immediately below
      let nestedHtml = "";
      if (i < lines.length) {
        const nm = lines[i].match(/^(\s*)([-*+]|\d+\.)\s+/);
        if (nm && nm[1].length > baseIndent) {
          const sub = parseList(lines, i);
          nestedHtml = sub.html;
          i = sub.nextIndex;
        }
      }

      html += "<li" + liClass + ' data-line="' + itemLine + '">' + liInner + nestedHtml + "</li>";
    }

    html += "</" + tag + ">";
    return { html: html, nextIndex: i };
  }

  function renderMarkdown() {
    if (!state.currentPath && !state.virtualName) {
      el.readerContent.innerHTML = "";
      state.headings = [];
      renderToc();
      return;
    }

    const parsed = parseMarkdown(state.content);
    el.readerContent.innerHTML = parsed.html;
    state.headings = parsed.headings;
    renderToc();
    bindReaderInteractions();

    if (!el.searchBar.classList.contains("hidden") && el.searchInput.value.trim()) {
      performSearch(el.searchInput.value);
    }
  }

  function bindReaderInteractions() {
    // Copy code buttons
    el.readerContent.querySelectorAll(".copy-code-btn").forEach(function (btn) {
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        const codeEl = btn.parentElement.querySelector("code");
        if (codeEl) {
          navigator.clipboard.writeText(codeEl.textContent || "").then(function () {
            btn.textContent = "Copié ✓";
            setTimeout(function () { btn.textContent = "Copier"; }, 1400);
          });
        }
      });
    });

    // Interactive checkboxes in Reader mode
    el.readerContent.querySelectorAll('input[type="checkbox"][data-line]').forEach(function (cb) {
      cb.addEventListener("click", function (e) {
        e.stopPropagation();
        const lineNum = parseInt(cb.getAttribute("data-line"), 10);
        const lines = state.content.split(/\r?\n/);
        if (lineNum >= 0 && lineNum < lines.length) {
          if (cb.checked) {
            lines[lineNum] = lines[lineNum].replace(/\[ \]/, "[x]");
          } else {
            lines[lineNum] = lines[lineNum].replace(/\[[xX]\]/, "[ ]");
          }
          state.content = lines.join("\n");
          const li = cb.closest("li");
          if (li) li.classList.toggle("task-done", cb.checked);
          if (state.currentPath) {
            saveCurrentFile(true);
          }
        }
      });
    });

    // Local markdown links & heading anchors
    el.readerContent.querySelectorAll("a[data-local-href]").forEach(function (a) {
      a.addEventListener("click", async function (e) {
        e.preventDefault();
        const href = a.getAttribute("data-local-href") || "";
        if (href.startsWith("#")) {
          const target = document.getElementById(href.slice(1));
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
        if (!state.currentPath) return;
        const res = await apiPost("/api/file/resolve-link", {
          basePath: state.currentPath,
          href: href
        });
        if (res && res.exists && res.path) {
          await openFile(res.path);
        } else {
          showToast("Fichier lié introuvable : " + href);
        }
      });
    });
  }

  // History Panel
  function formatRelativeDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    const now = new Date();
    const diffMin = Math.floor((now - d) / 60000);
    if (diffMin < 1) return "À l'instant";
    if (diffMin < 60) return "Il y a " + diffMin + " min";
    const sameDay = d.toDateString() === now.toDateString();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    if (sameDay) return "Aujourd'hui " + hh + ":" + mm;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return "Hier " + hh + ":" + mm;
    return d.toLocaleDateString("fr-FR");
  }

  function renderHistory() {
    const q = (el.historyFilter.value || "").trim().toLowerCase();
    const items = state.history.filter(function (h) {
      if (!q) return true;
      return (h.name || "").toLowerCase().includes(q) || (h.folder || "").toLowerCase().includes(q);
    });

    el.historyCount.textContent = String(state.history.length);
    el.historyList.innerHTML = "";

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = q ? "Aucun résultat." : "Aucun fichier récent.";
      el.historyList.appendChild(empty);
      return;
    }

    items.forEach(function (item) {
      const row = document.createElement("div");
      const isActive = state.currentPath && item.path.toLowerCase() === state.currentPath.toLowerCase();
      row.className = "hist-item" + (isActive ? " active" : "");
      row.title = item.path;

      const pinBtn = document.createElement("button");
      pinBtn.className = "hist-pin" + (item.pinned ? " pinned" : "");
      pinBtn.textContent = item.pinned ? "★" : "☆";
      pinBtn.title = item.pinned ? "Désépingler des favoris" : "Épingler en favori";
      pinBtn.addEventListener("click", async function (e) {
        e.stopPropagation();
        const res = await apiPost("/api/history/pin", { path: item.path });
        if (res && res.ok) {
          state.history = res.history;
          renderHistory();
        }
      });

      const info = document.createElement("div");
      info.className = "hist-info";

      const nameEl = document.createElement("div");
      nameEl.className = "hist-name";
      nameEl.textContent = item.name;

      const folderEl = document.createElement("div");
      folderEl.className = "hist-folder";
      folderEl.textContent = item.folder;

      const dateEl = document.createElement("div");
      dateEl.className = "hist-date";
      dateEl.textContent = formatRelativeDate(item.lastOpenedUtc);

      info.appendChild(nameEl);
      info.appendChild(folderEl);
      info.appendChild(dateEl);

      const remBtn = document.createElement("button");
      remBtn.className = "hist-remove";
      remBtn.textContent = "✕";
      remBtn.title = "Retirer de l'historique";
      remBtn.addEventListener("click", async function (e) {
        e.stopPropagation();
        const res = await apiPost("/api/history/remove", { path: item.path });
        if (res && res.ok) {
          state.history = res.history;
          renderHistory();
        }
      });

      row.appendChild(pinBtn);
      row.appendChild(info);
      row.appendChild(remBtn);

      row.addEventListener("click", function () {
        openFile(item.path);
      });

      el.historyList.appendChild(row);
    });
  }

  // Table of Contents
  function renderToc() {
    el.tocList.innerHTML = "";
    if (!state.headings.length) {
      const empty = document.createElement("div");
      empty.className = "toc-empty";
      empty.textContent = "Aucun titre détecté dans ce document.";
      el.tocList.appendChild(empty);
      return;
    }

    state.headings.forEach(function (h) {
      if (h.level > 4) return;
      const a = document.createElement("a");
      a.className = "toc-link toc-l" + h.level;
      a.textContent = h.text;
      a.setAttribute("data-target-id", h.id);
      a.addEventListener("click", function (e) {
        e.preventDefault();
        if (state.mode === "edit") {
          const lines = el.editorTextarea.value.split(/\r?\n/);
          let offset = 0;
          for (let i = 0; i < h.line && i < lines.length; i++) offset += lines[i].length + 1;
          el.editorTextarea.focus();
          el.editorTextarea.setSelectionRange(offset, offset);
          const ratio = h.line / Math.max(1, lines.length);
          el.editorTextarea.scrollTop = Math.max(0, ratio * el.editorTextarea.scrollHeight - 80);
          return;
        }
        const target = document.getElementById(h.id);
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
      el.tocList.appendChild(a);
    });
  }

  el.readerView.addEventListener("scroll", function () {
    if (!state.settings.tocOpen || !state.headings.length) return;
    const viewTop = el.readerView.getBoundingClientRect().top + 90;
    let currentId = state.headings[0].id;
    for (let i = 0; i < state.headings.length; i++) {
      const node = document.getElementById(state.headings[i].id);
      if (node && node.getBoundingClientRect().top <= viewTop) {
        currentId = state.headings[i].id;
      }
    }
    el.tocList.querySelectorAll(".toc-link").forEach(function (link) {
      link.classList.toggle("active", link.getAttribute("data-target-id") === currentId);
    });
  });

  // Search (Reader & Editor)
  function clearSearchHighlights() {
    el.readerContent.querySelectorAll("mark.find-hit").forEach(function (mark) {
      const text = document.createTextNode(mark.textContent);
      mark.parentNode.replaceChild(text, mark);
    });
    el.readerContent.normalize();
    state.searchHits = [];
    state.searchIdx = -1;
    el.searchCount.textContent = "0 / 0";
  }

  function performSearch(query) {
    const q = (query || "").trim();
    if (state.mode === "read") {
      clearSearchHighlights();
      if (!q) return;
      const qLower = q.toLowerCase();
      const walker = document.createTreeWalker(el.readerContent, NodeFilter.SHOW_TEXT, null, false);
      const textNodes = [];
      let n;
      while ((n = walker.nextNode())) {
        if (n.nodeValue && n.nodeValue.toLowerCase().includes(qLower)) {
          if (!n.parentElement.closest("button")) {
            textNodes.push(n);
          }
        }
      }

      textNodes.forEach(function (node) {
        const val = node.nodeValue;
        const lower = val.toLowerCase();
        const frag = document.createDocumentFragment();
        let pos = 0;
        let idx;
        while ((idx = lower.indexOf(qLower, pos)) !== -1) {
          if (idx > pos) frag.appendChild(document.createTextNode(val.slice(pos, idx)));
          const mark = document.createElement("mark");
          mark.className = "find-hit";
          mark.textContent = val.slice(idx, idx + q.length);
          frag.appendChild(mark);
          state.searchHits.push(mark);
          pos = idx + q.length;
        }
        if (pos < val.length) frag.appendChild(document.createTextNode(val.slice(pos)));
        node.parentNode.replaceChild(frag, node);
      });

      if (state.searchHits.length > 0) {
        jumpSearchHit(0);
      }
    } else {
      // Editor search
      state.searchHits = [];
      if (!q) {
        el.searchCount.textContent = "0 / 0";
        return;
      }
      const txt = el.editorTextarea.value.toLowerCase();
      const qLower = q.toLowerCase();
      let pos = 0;
      let idx;
      while ((idx = txt.indexOf(qLower, pos)) !== -1) {
        state.searchHits.push({ start: idx, end: idx + q.length });
        pos = idx + q.length;
      }
      if (state.searchHits.length > 0) {
        jumpSearchHit(0);
      } else {
        el.searchCount.textContent = "0 / 0";
      }
    }
  }

  function jumpSearchHit(index) {
    if (!state.searchHits.length) return;
    const len = state.searchHits.length;
    state.searchIdx = ((index % len) + len) % len;
    el.searchCount.textContent = (state.searchIdx + 1) + " / " + len;

    if (state.mode === "read") {
      state.searchHits.forEach(function (m, idx) {
        m.classList.toggle("current", idx === state.searchIdx);
      });
      state.searchHits[state.searchIdx].scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      const hit = state.searchHits[state.searchIdx];
      el.editorTextarea.focus();
      el.editorTextarea.setSelectionRange(hit.start, hit.end);
      const before = el.editorTextarea.value.slice(0, hit.start);
      const lineIdx = before.split(/\r?\n/).length;
      const totalLines = el.editorTextarea.value.split(/\r?\n/).length;
      el.editorTextarea.scrollTop = Math.max(0, (lineIdx / Math.max(1, totalLines)) * el.editorTextarea.scrollHeight - 120);
    }
  }

  function openSearch() {
    el.searchBar.classList.remove("hidden");
    el.searchInput.focus();
    el.searchInput.select();
    if (el.searchInput.value) performSearch(el.searchInput.value);
  }

  function closeSearch() {
    el.searchBar.classList.add("hidden");
    clearSearchHighlights();
  }

  // Editor Formatting Helpers & Smart Enter/Tab
  function wrapSelection(prefix, suffix, placeholder) {
    const ta = el.editorTextarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const val = ta.value;
    const sel = val.slice(start, end) || placeholder;
    ta.setRangeText(prefix + sel + suffix, start, end, "select");
    if (start === end) {
      ta.setSelectionRange(start + prefix.length, start + prefix.length + sel.length);
    }
    ta.focus();
    onEditorInput();
  }

  function prefixCurrentLine(prefix) {
    const ta = el.editorTextarea;
    const pos = ta.selectionStart;
    const val = ta.value;
    const lineStart = val.lastIndexOf("\n", pos - 1) + 1;
    ta.setRangeText(prefix, lineStart, lineStart, "end");
    ta.focus();
    onEditorInput();
  }

  function insertTextAtCursor(snippet) {
    const ta = el.editorTextarea;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    ta.setRangeText(snippet, start, end, "end");
    ta.focus();
    onEditorInput();
  }

  document.querySelectorAll(".et-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const cmd = btn.getAttribute("data-md");
      if (cmd === "bold") wrapSelection("**", "**", "texte en gras");
      else if (cmd === "italic") wrapSelection("*", "*", "texte en italique");
      else if (cmd === "strike") wrapSelection("~~", "~~", "texte barré");
      else if (cmd === "h1") prefixCurrentLine("# ");
      else if (cmd === "h2") prefixCurrentLine("## ");
      else if (cmd === "h3") prefixCurrentLine("### ");
      else if (cmd === "ul") prefixCurrentLine("- ");
      else if (cmd === "ol") prefixCurrentLine("1. ");
      else if (cmd === "task") prefixCurrentLine("- [ ] ");
      else if (cmd === "quote") prefixCurrentLine("> ");
      else if (cmd === "code") wrapSelection("```\n", "\n```", "code");
      else if (cmd === "table") insertTextAtCursor("\n| Colonne 1 | Colonne 2 |\n| :--- | :--- |\n| Valeur 1 | Valeur 2 |\n");
      else if (cmd === "link") wrapSelection("[", "](https://)", "texte du lien");
    });
  });

  function onEditorInput() {
    state.content = el.editorTextarea.value;
    state.dirty = true;
    renderHeader();
    clearTimeout(state.autoSaveTimer);
    if (state.currentPath) {
      state.autoSaveTimer = setTimeout(function () {
        saveCurrentFile(true);
      }, 1500);
    }
  }

  el.editorTextarea.addEventListener("input", onEditorInput);

  el.editorTextarea.addEventListener("keydown", function (e) {
    // Tab indentation
    if (e.key === "Tab") {
      e.preventDefault();
      const start = el.editorTextarea.selectionStart;
      const end = el.editorTextarea.selectionEnd;
      el.editorTextarea.setRangeText("  ", start, end, "end");
      onEditorInput();
      return;
    }

    // Smart list continuation on Enter
    if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey) {
      const pos = el.editorTextarea.selectionStart;
      const val = el.editorTextarea.value;
      const lineStart = val.lastIndexOf("\n", pos - 1) + 1;
      const currentLine = val.slice(lineStart, pos);

      const taskM = currentLine.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/);
      const ulM = currentLine.match(/^(\s*[-*+]\s+)(.*)$/);
      const olM = currentLine.match(/^(\s*)(\d+)(\.\s+)(.*)$/);

      if (taskM) {
        e.preventDefault();
        if (!taskM[2].trim()) {
          el.editorTextarea.setRangeText("", lineStart, pos, "end");
        } else {
          const prefix = taskM[1].replace(/\[[xX]\]/, "[ ]");
          el.editorTextarea.setRangeText("\n" + prefix, pos, pos, "end");
        }
        onEditorInput();
      } else if (ulM) {
        e.preventDefault();
        if (!ulM[2].trim()) {
          el.editorTextarea.setRangeText("", lineStart, pos, "end");
        } else {
          el.editorTextarea.setRangeText("\n" + ulM[1], pos, pos, "end");
        }
        onEditorInput();
      } else if (olM) {
        e.preventDefault();
        if (!olM[4].trim()) {
          el.editorTextarea.setRangeText("", lineStart, pos, "end");
        } else {
          const nextNum = parseInt(olM[2], 10) + 1;
          el.editorTextarea.setRangeText("\n" + olM[1] + nextNum + olM[3], pos, pos, "end");
        }
        onEditorInput();
      }
    }
  });

  // Topbar & Button Listeners
  el.btnHistory.addEventListener("click", function () {
    state.settings.historyOpen = !state.settings.historyOpen;
    applySettings();
    saveSettingsDebounced();
  });

  el.btnCloseHistory.addEventListener("click", function () {
    state.settings.historyOpen = false;
    applySettings();
    saveSettingsDebounced();
  });

  el.historyFilter.addEventListener("input", renderHistory);

  el.btnToc.addEventListener("click", function () {
    state.settings.tocOpen = !state.settings.tocOpen;
    applySettings();
    saveSettingsDebounced();
  });

  el.btnCloseToc.addEventListener("click", function () {
    state.settings.tocOpen = false;
    applySettings();
    saveSettingsDebounced();
  });

  el.btnOpen.addEventListener("click", triggerOpenDialog);
  el.emptyOpen.addEventListener("click", triggerOpenDialog);
  el.btnNew.addEventListener("click", triggerNewDialog);
  el.emptyNew.addEventListener("click", triggerNewDialog);
  if (el.btnRefresh) el.btnRefresh.addEventListener("click", refreshCurrentFile);

  el.btnZoomOut.addEventListener("click", function () { setZoom(state.settings.zoom - 10, true); });
  el.btnZoomIn.addEventListener("click", function () { setZoom(state.settings.zoom + 10, true); });
  el.btnZoomReset.addEventListener("click", function () { setZoom(100, true); });

  el.btnModeToggle.addEventListener("click", function () {
    if (state.mode === "read") {
      enterEditMode();
    } else {
      exitEditMode();
    }
  });

  el.btnTheme.addEventListener("click", function () {
    state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
    applySettings();
    saveSettingsDebounced();
  });

  el.btnSearch.addEventListener("click", function () {
    if (el.searchBar.classList.contains("hidden")) openSearch();
    else closeSearch();
  });
  el.searchInput.addEventListener("input", function () { performSearch(el.searchInput.value); });
  el.searchInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      jumpSearchHit(state.searchIdx + (e.shiftKey ? -1 : 1));
    } else if (e.key === "Escape") {
      closeSearch();
    }
  });
  el.searchPrev.addEventListener("click", function () { jumpSearchHit(state.searchIdx - 1); });
  el.searchNext.addEventListener("click", function () { jumpSearchHit(state.searchIdx + 1); });
  el.searchClose.addEventListener("click", closeSearch);

  // Tools Menu
  el.btnMenu.addEventListener("click", function (e) {
    e.stopPropagation();
    el.toolsMenu.classList.toggle("hidden");
  });

  document.addEventListener("click", function (e) {
    if (!el.toolsMenu.contains(e.target) && e.target !== el.btnMenu) {
      el.toolsMenu.classList.add("hidden");
    }
  });

  document.querySelectorAll(".width-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      const val = Number(btn.getAttribute("data-width"));
      state.settings.maxWidth = isNaN(val) ? 0 : val;
      applySettings();
      saveSettingsDebounced();
      el.toolsMenu.classList.add("hidden");
    });
  });

  el.actPrint.addEventListener("click", function () {
    el.toolsMenu.classList.add("hidden");
    if (state.mode === "edit") {
      exitEditMode().then(function () { window.print(); });
    } else {
      window.print();
    }
  });

  el.actCopyRich.addEventListener("click", async function () {
    el.toolsMenu.classList.add("hidden");
    try {
      const html = el.readerContent.innerHTML;
      const text = el.readerContent.innerText;
      if (window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([text], { type: "text/plain" })
          })
        ]);
      } else {
        await navigator.clipboard.writeText(text);
      }
      showToast("Contenu mis en forme copié dans le presse-papiers !");
    } catch (err) {
      navigator.clipboard.writeText(el.readerContent.innerText || "");
      showToast("Texte copié dans le presse-papiers");
    }
  });

  el.actAssociate.addEventListener("click", async function () {
    el.toolsMenu.classList.add("hidden");
    const res = await apiPost("/api/windows/associate", {});
    showToast(res.message || (res.ok ? "Association Windows terminée" : "Échec de l'association"), 4200);
  });

  // Keyboard Shortcuts
  window.addEventListener("keydown", function (e) {
    const ctrl = e.ctrlKey || e.metaKey;

    if (e.key === "F5") {
      e.preventDefault();
      refreshCurrentFile();
      return;
    }

    if (e.key === "Escape") {
      if (!el.toolsMenu.classList.contains("hidden")) {
        el.toolsMenu.classList.add("hidden");
        return;
      }
      if (!el.searchBar.classList.contains("hidden")) {
        closeSearch();
        return;
      }
      if (state.mode === "edit") {
        e.preventDefault();
        exitEditMode();
        return;
      }
    }

    if (!ctrl) return;

    const k = e.key.toLowerCase();
    if (k === "e") {
      e.preventDefault();
      if (state.mode === "read") enterEditMode();
      else exitEditMode();
    } else if (k === "s") {
      e.preventDefault();
      if (state.mode === "edit") state.content = el.editorTextarea.value;
      saveCurrentFile(false);
    } else if (k === "o") {
      e.preventDefault();
      triggerOpenDialog();
    } else if (k === "n") {
      e.preventDefault();
      triggerNewDialog();
    } else if (k === "h") {
      e.preventDefault();
      el.btnHistory.click();
    } else if (k === "m") {
      e.preventDefault();
      el.btnToc.click();
    } else if (k === "f") {
      e.preventDefault();
      openSearch();
    } else if (k === "0") {
      e.preventDefault();
      setZoom(100, true);
    } else if (k === "=" || k === "+") {
      e.preventDefault();
      setZoom(state.settings.zoom + 10, true);
    } else if (k === "-") {
      e.preventDefault();
      setZoom(state.settings.zoom - 10, true);
    } else if (k === "b" && state.mode === "edit") {
      e.preventDefault();
      wrapSelection("**", "**", "texte en gras");
    } else if (k === "i" && state.mode === "edit") {
      e.preventDefault();
      wrapSelection("*", "*", "texte en italique");
    }
  });

  // Drag and Drop Markdown Files
  let dragDepth = 0;
  window.addEventListener("dragenter", function (e) {
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      dragDepth++;
      el.dropOverlay.classList.remove("hidden");
    }
  });

  window.addEventListener("dragover", function (e) {
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
    }
  });

  window.addEventListener("dragleave", function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      el.dropOverlay.classList.add("hidden");
    }
  });

  window.addEventListener("drop", function (e) {
    e.preventDefault();
    dragDepth = 0;
    el.dropOverlay.classList.add("hidden");

    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async function () {
      const content = typeof reader.result === "string" ? reader.result : "";
      const res = await apiPost("/api/file/resolve-drop", {
        name: file.name,
        size: file.size,
        content: content
      });
      if (res && res.found && res.path) {
        await openFile(res.path);
      } else {
        state.currentPath = null;
        state.virtualName = file.name;
        state.content = content;
        state.mtime = "";
        state.dirty = false;
        setModeUI("read");
        renderMarkdown();
        showToast("Aperçu ouvert. Cliquez sur Enregistrer (Ctrl+S) pour choisir où sauvegarder.", 3400);
      }
    };
    reader.readAsText(file, "UTF-8");
  });

  // Heartbeat & External File Watcher
  async function sendHeartbeat() {
    try {
      const res = await apiPost("/api/heartbeat", { clientId: clientId });
      if (res && res.pendingFile) {
        await openFile(res.pendingFile);
      }
    } catch (e) {}
  }

  async function checkExternalChange() {
    if (state.mode !== "read" || !state.currentPath || !state.mtime) return;
    try {
      const res = await apiPost("/api/file/check", {
        path: state.currentPath,
        mtime: state.mtime
      });
      if (res && res.changed) {
        const prevScroll = el.readerView.scrollTop;
        state.content = res.content || "";
        state.mtime = res.mtime || "";
        renderMarkdown();
        el.readerView.scrollTop = prevScroll;
        showToast("Document actualisé depuis le disque", 1800);
      }
    } catch (e) {}
  }

  window.addEventListener("beforeunload", function () {
    try {
      const blob = new Blob([JSON.stringify({ clientId: clientId })], { type: "application/json" });
      navigator.sendBeacon("/api/bye", blob);
    } catch (e) {}
  });

  // Init
  async function init() {
    const params = new URLSearchParams(window.location.search);
    const target = params.get("target") || "";
    const stateUrl = target ? "/api/state?target=" + encodeURIComponent(target) : "/api/state";

    try {
      const data = await apiGet(stateUrl);
      if (data.settings) {
        state.settings = Object.assign(state.settings, data.settings);
      }
      if (Array.isArray(data.history)) {
        state.history = data.history;
      }
      applySettings();
      renderHistory();

      if (data.lastFile) {
        await openFile(data.lastFile);
      } else {
        renderHeader();
      }
    } catch (err) {
      showToast("Erreur d'initialisation : " + err.message);
    }

    sendHeartbeat();
    setInterval(sendHeartbeat, 3000);
    setInterval(checkExternalChange, 2500);
  }

  init();
})();
