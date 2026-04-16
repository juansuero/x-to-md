// X to Markdown - content script
// Extracts tweets, threads and articles from x.com / twitter.com and converts them to Markdown.

(() => {
  "use strict";

  /* ---------- helpers ---------- */

  const qs = (root, sel) => (root || document).querySelector(sel);
  const qsa = (root, sel) => Array.from((root || document).querySelectorAll(sel));

  const absUrl = (href) => {
    if (!href) return "";
    try { return new URL(href, location.origin).href; } catch { return href; }
  };

  // Replace problematic filename chars
  const safeFile = (s) =>
    (s || "x-post").replace(/[\\/:*?"<>|\n\r\t]+/g, "-").replace(/\s+/g, "-").slice(0, 80);

  /* ---------- tweet text rendering ---------- */
  // The tweetText div contains a mix of <span> text, <a> links, <img alt="emoji"> and <div> line breaks.
  function renderTweetText(el) {
    if (!el) return "";
    let out = "";
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        out += node.textContent;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;
      if (tag === "BR") { out += "\n"; return; }
      if (tag === "IMG") {
        // X inlines emoji as <img alt="😀">
        const alt = node.getAttribute("alt");
        if (alt) out += alt;
        return;
      }
      if (tag === "A") {
        const text = node.innerText.trim();
        const href = absUrl(node.getAttribute("href"));
        // hashtags/mentions: keep as plain text with link
        if (text.startsWith("#") || text.startsWith("@") || text.startsWith("$")) {
          out += `[${text}](${href})`;
        } else if (/^https?:\/\//i.test(text) || /\w+\.\w+/.test(text)) {
          // external/t.co link — use the expanded/visible text
          out += `[${text}](${href})`;
        } else {
          out += `[${text}](${href})`;
        }
        return;
      }
      // spans / divs / other inline: recurse
      // A top-level DIV inside tweetText often means a visual line break
      if (tag === "DIV" && out.length && !out.endsWith("\n")) out += "\n";
      node.childNodes.forEach(walk);
      if (tag === "DIV" && !out.endsWith("\n")) out += "\n";
    };
    el.childNodes.forEach(walk);
    // collapse 3+ newlines into 2
    return out.replace(/\n{3,}/g, "\n\n").trim();
  }

  /* ---------- media extraction ---------- */
  function extractMedia(article) {
    const media = [];
    // Photos
    qsa(article, '[data-testid="tweetPhoto"] img').forEach((img) => {
      let src = img.getAttribute("src") || "";
      // upgrade to orig if possible
      src = src.replace(/&name=\w+$/, "&name=orig").replace(/\?name=\w+$/, "?name=orig");
      if (src) media.push({ type: "image", url: src, alt: img.getAttribute("alt") || "" });
    });
    // Videos — poster image is the best we can link to without external APIs
    qsa(article, 'video').forEach((v) => {
      const poster = v.getAttribute("poster");
      if (poster) media.push({ type: "video", url: poster, alt: "video" });
    });
    // Card (link preview)
    const card = qs(article, '[data-testid="card.wrapper"]');
    if (card) {
      const link = qs(card, 'a[href]');
      const title = qs(card, '[data-testid="card.layoutLarge.detail"] span, [data-testid="card.layoutSmall.detail"] span');
      if (link) {
        media.push({
          type: "card",
          url: absUrl(link.getAttribute("href")),
          alt: title ? title.innerText.trim() : "link"
        });
      }
    }
    return media;
  }

  /* ---------- tweet extraction ---------- */
  function extractTweet(article) {
    // Author
    const userBlock = qs(article, '[data-testid="User-Name"]');
    let name = "", handle = "";
    if (userBlock) {
      const spans = qsa(userBlock, "span")
        .map((s) => s.innerText.trim())
        .filter(Boolean);
      // First non-@ span is the display name, first @ span is the handle
      name = spans.find((s) => !s.startsWith("@")) || "";
      handle = spans.find((s) => s.startsWith("@")) || "";
    }

    // Text
    const text = renderTweetText(qs(article, '[data-testid="tweetText"]'));

    // Time + permalink
    const timeEl = qs(article, "time");
    const datetime = timeEl ? timeEl.getAttribute("datetime") : "";
    let permalink = "";
    const linkAnchor = timeEl ? timeEl.closest("a") : null;
    if (linkAnchor) permalink = absUrl(linkAnchor.getAttribute("href"));
    if (!permalink) {
      const anyStatus = qs(article, 'a[href*="/status/"]');
      if (anyStatus) permalink = absUrl(anyStatus.getAttribute("href"));
    }

    // Stats
    const stat = (testid) => {
      const el = qs(article, `[data-testid="${testid}"]`);
      if (!el) return "";
      const n = el.innerText.trim().split("\n")[0];
      return n || "";
    };
    const stats = {
      replies: stat("reply"),
      reposts: stat("retweet"),
      likes: stat("like"),
      views: (() => {
        const el = qs(article, 'a[href*="/analytics"]');
        return el ? el.innerText.trim().split("\n")[0] : "";
      })()
    };

    // Quoted tweet (a nested article-like block inside the tweet)
    let quoted = null;
    // Heuristic: div with role="link" that contains a User-Name block inside the article
    const innerQuote = qsa(article, 'div[role="link"]').find((d) =>
      qs(d, '[data-testid="User-Name"]') && qs(d, '[data-testid="tweetText"]')
    );
    if (innerQuote) {
      const qUser = qs(innerQuote, '[data-testid="User-Name"]');
      const qSpans = qUser ? qsa(qUser, "span").map((s) => s.innerText.trim()).filter(Boolean) : [];
      quoted = {
        name: qSpans.find((s) => !s.startsWith("@")) || "",
        handle: qSpans.find((s) => s.startsWith("@")) || "",
        text: renderTweetText(qs(innerQuote, '[data-testid="tweetText"]'))
      };
    }

    const media = extractMedia(article);

    return { name, handle, text, datetime, permalink, stats, media, quoted };
  }

  /* ---------- thread detection ---------- */
  // On a status page, X renders the focused tweet and then subsequent replies.
  // A "thread" = consecutive tweets by the same author starting from the focused one
  // (or from the first one on a timeline page).
  function collectTweets(mode /* "single" | "thread" | "page" */) {
    const articles = qsa(document, 'article[data-testid="tweet"]');
    if (articles.length === 0) return [];

    // Try to find the focused article (permalink view). X marks it by being
    // the one whose <time> link matches the current URL path.
    const currentPath = location.pathname;
    let focusedIdx = articles.findIndex((a) => {
      const t = qs(a, "time");
      const anchor = t ? t.closest("a") : null;
      if (!anchor) return false;
      return anchor.getAttribute("href") === currentPath;
    });
    if (focusedIdx < 0) focusedIdx = 0;

    if (mode === "single") return [extractTweet(articles[focusedIdx])];

    if (mode === "page") return articles.map(extractTweet);

    // mode === "thread": focused + consecutive same-author tweets below it
    const focused = extractTweet(articles[focusedIdx]);
    const thread = [focused];
    const author = focused.handle;
    for (let i = focusedIdx + 1; i < articles.length; i++) {
      const t = extractTweet(articles[i]);
      if (t.handle && author && t.handle === author) {
        thread.push(t);
      } else {
        break; // stop at first non-author reply
      }
    }
    return thread;
  }

  /* ---------- article (long-form) extraction ---------- */
  // X Articles live at /i/article/<id> or have data-testid="longform..."
  function extractArticle() {
    const article =
      qs(document, '[data-testid="longformNoteTweet"]') ||
      qs(document, 'article[data-testid="tweet"]');
    if (!article) return null;

    // Author + time (same selectors as a tweet)
    const userBlock = qs(article, '[data-testid="User-Name"]');
    let name = "", handle = "";
    if (userBlock) {
      const spans = qsa(userBlock, "span").map((s) => s.innerText.trim()).filter(Boolean);
      name = spans.find((s) => !s.startsWith("@")) || "";
      handle = spans.find((s) => s.startsWith("@")) || "";
    }
    const timeEl = qs(article, "time");
    const datetime = timeEl ? timeEl.getAttribute("datetime") : "";

    // Body container — prefer longform container if present
    const body =
      qs(article, '[data-testid="longformNoteTweet"]') ||
      qs(article, 'div[lang]') || // tweetText wrapper
      article;

    // Convert body HTML to markdown
    const md = htmlToMarkdown(body);

    // Try to extract a title: first H1/H2, or first line
    let title = "";
    const h = qs(body, "h1, h2, h3");
    if (h) title = h.innerText.trim();
    if (!title) {
      const firstLine = md.split("\n").find((l) => l.trim());
      title = firstLine ? firstLine.replace(/^#+\s*/, "").slice(0, 100) : "Artículo";
    }

    return {
      kind: "article",
      title,
      name,
      handle,
      datetime,
      url: location.href,
      markdown: md
    };
  }

  /* ---------- generic HTML → Markdown (minimal, good enough for X articles) ---------- */
  function htmlToMarkdown(root) {
    if (!root) return "";
    const out = [];
    const walk = (node, ctx = {}) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        out.push(node.textContent);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName;
      const pushBlock = (prefix, suffix) => {
        if (out.length && !out[out.length - 1].endsWith("\n")) out.push("\n");
        out.push("\n");
        if (prefix) out.push(prefix);
        node.childNodes.forEach((c) => walk(c, ctx));
        if (suffix) out.push(suffix);
        out.push("\n\n");
      };
      switch (tag) {
        case "H1": pushBlock("# ", ""); return;
        case "H2": pushBlock("## ", ""); return;
        case "H3": pushBlock("### ", ""); return;
        case "H4": pushBlock("#### ", ""); return;
        case "H5": pushBlock("##### ", ""); return;
        case "H6": pushBlock("###### ", ""); return;
        case "P":  pushBlock("", ""); return;
        case "BR": out.push("  \n"); return;
        case "HR": out.push("\n\n---\n\n"); return;
        case "STRONG":
        case "B": {
          out.push("**");
          node.childNodes.forEach((c) => walk(c, ctx));
          out.push("**");
          return;
        }
        case "EM":
        case "I": {
          out.push("*");
          node.childNodes.forEach((c) => walk(c, ctx));
          out.push("*");
          return;
        }
        case "CODE": {
          // inline code
          if (node.parentElement && node.parentElement.tagName === "PRE") {
            // handled by PRE
            node.childNodes.forEach((c) => walk(c, ctx));
            return;
          }
          out.push("`");
          out.push(node.innerText);
          out.push("`");
          return;
        }
        case "PRE": {
          out.push("\n\n```\n");
          out.push(node.innerText.replace(/\n+$/, ""));
          out.push("\n```\n\n");
          return;
        }
        case "BLOCKQUOTE": {
          const inner = [];
          node.childNodes.forEach((c) => {
            const sub = htmlToMarkdown(c.nodeType === 1 ? c : (() => { const w = document.createElement("span"); w.appendChild(c.cloneNode(true)); return w; })());
            inner.push(sub);
          });
          const block = inner.join("").split("\n").map((l) => "> " + l).join("\n");
          out.push("\n\n" + block + "\n\n");
          return;
        }
        case "UL":
        case "OL": {
          out.push("\n");
          let i = 1;
          Array.from(node.children).forEach((li) => {
            if (li.tagName !== "LI") return;
            const marker = tag === "OL" ? `${i}. ` : "- ";
            const sub = htmlToMarkdown(li).trim().replace(/\n/g, "\n  ");
            out.push(marker + sub + "\n");
            i++;
          });
          out.push("\n");
          return;
        }
        case "A": {
          const href = absUrl(node.getAttribute("href"));
          const text = node.innerText.trim();
          if (!text) return;
          out.push(`[${text}](${href})`);
          return;
        }
        case "IMG": {
          const src = absUrl(node.getAttribute("src"));
          const alt = node.getAttribute("alt") || "";
          if (src) out.push(`![${alt}](${src})`);
          return;
        }
        case "SCRIPT":
        case "STYLE":
        case "NOSCRIPT":
          return;
        default:
          node.childNodes.forEach((c) => walk(c, ctx));
      }
    };
    walk(root);
    return out.join("").replace(/\n{3,}/g, "\n\n").trim();
  }

  /* ---------- markdown assembly for tweets/threads ---------- */
  function tweetToMarkdown(t, { heading = false } = {}) {
    const lines = [];
    const header = `${t.name || ""} ${t.handle ? `(${t.handle})` : ""}`.trim();
    if (heading && header) lines.push(`## ${header}`);
    else if (header) lines.push(`**${header}**`);

    const metaBits = [];
    if (t.datetime) {
      const d = new Date(t.datetime);
      if (!isNaN(d)) metaBits.push(d.toISOString().replace("T", " ").slice(0, 16) + " UTC");
    }
    if (t.permalink) metaBits.push(`[Ver en X](${t.permalink})`);
    if (metaBits.length) lines.push(`_${metaBits.join(" · ")}_`);

    lines.push("");
    if (t.text) lines.push(t.text);

    if (t.quoted && (t.quoted.text || t.quoted.handle)) {
      lines.push("");
      const qHeader = `${t.quoted.name || ""} ${t.quoted.handle ? `(${t.quoted.handle})` : ""}`.trim();
      const block = [
        qHeader ? `**${qHeader}**` : "",
        "",
        t.quoted.text || ""
      ].filter(Boolean).join("\n").split("\n").map((l) => `> ${l}`).join("\n");
      lines.push(block);
    }

    if (t.media && t.media.length) {
      lines.push("");
      t.media.forEach((m) => {
        if (m.type === "image") lines.push(`![${m.alt || "image"}](${m.url})`);
        else if (m.type === "video") lines.push(`[Vídeo (poster)](${m.url})`);
        else if (m.type === "card") lines.push(`🔗 [${m.alt || m.url}](${m.url})`);
      });
    }

    const s = t.stats || {};
    const statBits = [];
    if (s.replies) statBits.push(`💬 ${s.replies}`);
    if (s.reposts) statBits.push(`🔁 ${s.reposts}`);
    if (s.likes)   statBits.push(`❤️ ${s.likes}`);
    if (s.views)   statBits.push(`👁️ ${s.views}`);
    if (statBits.length) {
      lines.push("");
      lines.push(`_${statBits.join("  ·  ")}_`);
    }

    return lines.join("\n");
  }

  function buildOutput(mode) {
    // Detect article page first
    if (/\/i\/article\//.test(location.pathname) || qs(document, '[data-testid="longformNoteTweet"]')) {
      const art = extractArticle();
      if (art) {
        const front = [
          `# ${art.title}`,
          "",
          `_Por ${art.name} ${art.handle ? `(${art.handle})` : ""}${art.datetime ? " · " + new Date(art.datetime).toISOString().slice(0, 10) : ""}_`,
          "",
          `[Fuente](${art.url})`,
          "",
          "---",
          "",
          art.markdown
        ].join("\n");
        return { markdown: front, filename: safeFile(art.title) + ".md", count: 1, kind: "article" };
      }
    }

    const tweets = collectTweets(mode);
    if (!tweets.length) {
      return { markdown: "", filename: "x-post.md", count: 0, kind: "empty" };
    }

    const isThread = tweets.length > 1;
    const first = tweets[0];

    // --- single post: unchanged (full per-tweet block) ---
    if (!isThread) {
      const title = `Post de ${first.name} ${first.handle || ""}`.trim();
      const parts = [
        `# ${title}`,
        "",
        first.permalink ? `[Fuente](${first.permalink})` : "",
        "",
        "---",
        "",
        tweetToMarkdown(first, { heading: false }),
        ""
      ].filter((l) => l !== null && l !== undefined);
      const statusId = (first.permalink.match(/status\/(\d+)/) || [])[1] || Date.now();
      const filename = safeFile(`post-${first.handle || "x"}-${statusId}`) + ".md";
      return {
        markdown: parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n",
        filename,
        count: 1,
        kind: "tweet"
      };
    }

    // --- thread: autor UNA SOLA VEZ arriba, resto todo seguido ---
    const title = `Hilo de ${first.name} ${first.handle || ""}`.trim();
    const metaBits = [];
    if (first.datetime) {
      const d = new Date(first.datetime);
      if (!isNaN(d)) metaBits.push(d.toISOString().replace("T", " ").slice(0, 16) + " UTC");
    }
    if (first.permalink) metaBits.push(`[Fuente](${first.permalink})`);

    const parts = [];
    parts.push(`# ${title}`);
    parts.push("");
    if (metaBits.length) parts.push(`_${metaBits.join(" · ")}_`);
    parts.push("");
    parts.push("---");
    parts.push("");

    // cuerpo: texto de cada tweet separado por línea en blanco, con su media inline
    tweets.forEach((t) => {
      if (t.text) parts.push(t.text);

      if (t.quoted && (t.quoted.text || t.quoted.handle)) {
        const qHeader = `${t.quoted.name || ""} ${t.quoted.handle ? `(${t.quoted.handle})` : ""}`.trim();
        const block = [
          qHeader ? `**${qHeader}**` : "",
          "",
          t.quoted.text || ""
        ].filter(Boolean).join("\n").split("\n").map((l) => `> ${l}`).join("\n");
        parts.push("");
        parts.push(block);
      }

      if (t.media && t.media.length) {
        parts.push("");
        t.media.forEach((m) => {
          if (m.type === "image") parts.push(`![${m.alt || "image"}](${m.url})`);
          else if (m.type === "video") parts.push(`[Vídeo (poster)](${m.url})`);
          else if (m.type === "card") parts.push(`🔗 [${m.alt || m.url}](${m.url})`);
        });
      }

      parts.push("");
    });

    const statusId = (first.permalink.match(/status\/(\d+)/) || [])[1] || Date.now();
    const filename = safeFile(`hilo-${first.handle || "x"}-${statusId}`) + ".md";

    return {
      markdown: parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n",
      filename,
      count: tweets.length,
      kind: "thread"
    };
  }

  /* ---------- message bridge ---------- */
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "X2MD_EXTRACT") return;
    try {
      const result = buildOutput(msg.mode || "thread");
      sendResponse({ ok: true, ...result });
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message || err) });
    }
    return true; // keep channel open
  });
})();
