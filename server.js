"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const tls = require("tls");
const { execFile } = require("child_process");
const { URL } = require("url");

loadDotEnv(path.join(__dirname, ".env"));

const CONFIG = {
  port: Number(process.env.PORT || 3000),
  domain: process.env.ALLOWED_DOMAIN || "depoizon.my.id",
  domains: parseDomains(process.env.ALLOWED_DOMAINS || `${process.env.ALLOWED_DOMAIN || "depoizon.my.id"},uwu-depoistn.store`),
  prefix: process.env.ALIAS_PREFIX || "kyycaan",
  authMode: process.env.EMAIL_AUTH_MODE || (process.env.GMAIL_APP_PASSWORD ? "imap" : "gmail_api"),
  gmailAddress: process.env.GMAIL_ADDRESS || process.env.GMAIL_USER || "",
  gmailAppPassword: process.env.GMAIL_APP_PASSWORD || "",
  gmailUser: process.env.GMAIL_USER || "me",
  clientId: process.env.GMAIL_CLIENT_ID || "",
  clientSecret: process.env.GMAIL_CLIENT_SECRET || "",
  refreshToken: process.env.GMAIL_REFRESH_TOKEN || "",
  maxResults: Number(process.env.MAX_RESULTS || 20),
  searchWindow: process.env.GMAIL_SEARCH_WINDOW || "newer_than:30d",
  includeSpamTrash: String(process.env.INCLUDE_SPAM_TRASH || "true") === "true",
  aliasListStart: Number(process.env.ALIAS_LIST_START || 1),
  aliasListEnd: Number(process.env.ALIAS_LIST_END || 20)
};

const tokenCache = {
  accessToken: "",
  expiresAt: 0
};

const inboxCache = new Map();
const inboxPending = new Map();
const INBOX_CACHE_MS = Number(process.env.INBOX_CACHE_MS || 15000);
const MANUAL_ALIAS_UIDS = parseManualAliasUids(process.env.MANUAL_ALIAS_UIDS || "");

const requestHandler = async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      return sendEmpty(res, 204);
    }

    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/") {
      return sendFile(res, path.join(__dirname, "index.html"), "text/html; charset=utf-8");
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      return sendJson(res, 200, {
        mode: hasGmailCredentials() ? "connected" : "not_configured",
        domain: CONFIG.domain,
        domains: CONFIG.domains,
        prefix: CONFIG.prefix,
        authMode: CONFIG.authMode,
        gmailUser: maskEmail(CONFIG.gmailAddress || CONFIG.gmailUser),
        hasCredentials: hasGmailCredentials()
      });
    }

    if (req.method === "GET" && url.pathname === "/api/aliases") {
      const domain = validateDomain(url.searchParams.get("domain") || CONFIG.domain);
      return sendJson(res, 200, listAliases(domain));
    }

    if (req.method === "POST" && url.pathname === "/api/setup") {
      const body = await readJsonBody(req);
      const gmailAddress = String(body.gmailAddress || CONFIG.gmailAddress || "").trim();
      const appPassword = String(body.appPassword || "").replace(/\s+/g, "");

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(gmailAddress)) {
        throw publicError(400, "Alamat Gmail tidak valid.");
      }

      if (!/^[A-Za-z0-9]{16}$/.test(appPassword)) {
        throw publicError(400, "App password harus 16 karakter tanpa spasi.");
      }

      saveEnv({
        PORT: String(CONFIG.port),
        ALLOWED_DOMAIN: CONFIG.domain,
        ALIAS_PREFIX: CONFIG.prefix,
        EMAIL_AUTH_MODE: "imap",
        GMAIL_ADDRESS: gmailAddress,
        GMAIL_APP_PASSWORD: appPassword,
        IMAP_HOST: process.env.IMAP_HOST || "imap.gmail.com",
        IMAP_PORT: process.env.IMAP_PORT || "993",
        IMAP_SECURE: process.env.IMAP_SECURE || "true",
        IMAP_MAILBOX: process.env.IMAP_MAILBOX || "INBOX",
        GMAIL_SEARCH_WINDOW: CONFIG.searchWindow,
        MAX_RESULTS: String(CONFIG.maxResults),
        INCLUDE_SPAM_TRASH: String(CONFIG.includeSpamTrash)
      });

      CONFIG.authMode = "imap";
      CONFIG.gmailAddress = gmailAddress;
      CONFIG.gmailAppPassword = appPassword;

      return sendJson(res, 200, {
        ok: true,
        mode: "connected",
        authMode: CONFIG.authMode,
        gmailUser: maskEmail(CONFIG.gmailAddress),
        hasCredentials: true
      });
    }

    if (req.method === "GET" && url.pathname === "/api/inbox") {
      const alias = validateAlias(url.searchParams.get("alias") || "");
      const domain = validateDomain(url.searchParams.get("domain") || CONFIG.domain);
      const messages = await listInbox(alias, domain);
      logDebug(`route:inbox alias=${alias} domain=${domain} messages=${messages.length}`);
      return sendJson(res, 200, messages);
    }

    if (req.method === "GET" && url.pathname === "/api/search") {
      const alias = validateAlias(url.searchParams.get("alias") || "");
      const domain = validateDomain(url.searchParams.get("domain") || CONFIG.domain);
      const query = String(url.searchParams.get("q") || "").trim().toLowerCase();
      const messages = await listInbox(alias, domain);
      const filtered = query
        ? messages.filter((message) => [
            message.from,
            message.subject,
            message.body
          ].some((value) => String(value || "").toLowerCase().includes(query)))
        : messages;
      return sendJson(res, 200, filtered);
    }

    if (req.method === "GET" && url.pathname === "/api/diagnose-imap") {
      const result = await diagnoseImap();
      return sendJson(res, result.ok ? 200 : 502, result);
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/message/")) {
      const id = decodeURIComponent(url.pathname.replace("/api/message/", ""));
      const alias = url.searchParams.get("alias") || "";
      const domain = validateDomain(url.searchParams.get("domain") || CONFIG.domain);
      const message = await getMessage(id);

      if (alias) {
        const validAlias = validateAlias(alias);
        if (!messageMatchesSelectedAlias(message, validAlias, domain)) {
          return sendJson(res, 404, { error: "Pesan tidak cocok dengan alias aktif." });
        }
      }

      return sendJson(res, 200, message.publicMessage);
    }

    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    const status = error.statusCode || 500;
    return sendJson(res, status, {
      error: error.publicMessage || "Server error",
      detail: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
};

startConfiguredServers();

function startConfiguredServers() {
  const ports = Array.from(new Set([
    CONFIG.port,
    CONFIG.port === 3000 ? 3001 : 3000
  ]));

  ports.forEach(startServer);
}

function startServer(port) {
  const server = http.createServer(requestHandler);

  server.once("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.log(`Port ${port} is busy, skipping http://localhost:${port}`);
      return;
    }

    console.error(error);
  });

  server.listen(port, () => {
    console.log(`Inbox alias server running at http://localhost:${port}`);
  });
}

function listAliases(domain = CONFIG.domain) {
  const configured = String(process.env.ALIAS_LIST || "")
    .split(",")
    .map((alias) => alias.trim().toLowerCase())
    .filter(Boolean);
  const generated = [];

  for (let suffix = CONFIG.aliasListStart; suffix <= CONFIG.aliasListEnd; suffix += 1) {
    generated.push(`${CONFIG.prefix}${suffix}`);
  }

  const manualAliases = Array.from(MANUAL_ALIAS_UIDS.keys());
  const aliases = Array.from(new Set([...configured, ...generated, ...manualAliases]))
    .filter((alias) => {
      try {
        validateAlias(alias);
        return true;
      } catch {
        return false;
      }
    })
    .sort((a, b) => Number(a.replace(CONFIG.prefix, "")) - Number(b.replace(CONFIG.prefix, "")));

  return aliases.map((alias) => ({
    alias,
    suffix: alias.replace(CONFIG.prefix, ""),
    domain,
    email: `${alias}@${domain}`,
    unread: 0
  }));
}

async function listInbox(alias, domain = CONFIG.domain) {
  ensureMailboxConfigured();
  domain = validateDomain(domain);
  const cacheKey = `${domain}:${alias}`;

  if (CONFIG.authMode === "imap") {
    const cached = inboxCache.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < INBOX_CACHE_MS) {
      return cached.messages;
    }

    if (inboxPending.has(cacheKey)) {
      return inboxPending.get(cacheKey);
    }

    const pending = withTimeout(
      listInboxViaImap(alias, domain),
      Number(process.env.IMAP_OPERATION_TIMEOUT_MS || 20000),
      "Timeout membaca inbox Gmail IMAP. Cek koneksi internet, IMAP Gmail, dan app password."
    ).then((messages) => {
      inboxCache.set(cacheKey, { createdAt: Date.now(), messages });
      return messages;
    }).finally(() => {
      inboxPending.delete(cacheKey);
    });

    inboxPending.set(cacheKey, pending);
    return pending;
  }

  const fullAlias = `${alias}@${domain}`;
  const query = `${CONFIG.searchWindow} "${fullAlias}"`;
  const listUrl = new URL(`https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(CONFIG.gmailUser)}/messages`);
  listUrl.searchParams.set("maxResults", String(CONFIG.maxResults));
  listUrl.searchParams.set("includeSpamTrash", String(CONFIG.includeSpamTrash));
  listUrl.searchParams.set("q", query);

  const list = await gmailFetch(listUrl);
  const ids = Array.isArray(list.messages) ? list.messages.map((message) => message.id) : [];
  const loaded = await Promise.all(ids.map((id) => getRawMessage(id)));

  return loaded
    .filter((message) => messageMatchesAlias(message, alias, domain))
    .map((message) => toPublicMessage(message));
}

async function getMessage(id) {
  ensureMailboxConfigured();

  if (CONFIG.authMode === "imap") {
    return withTimeout(
      getMessageViaImap(id),
      Number(process.env.IMAP_OPERATION_TIMEOUT_MS || 20000),
      "Timeout membaca pesan Gmail IMAP. Cek koneksi internet, IMAP Gmail, dan app password."
    );
  }

  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw publicError(400, "ID pesan tidak valid.");
  }

  const rawMessage = await getRawMessage(id);
  return {
    rawMessage,
    publicMessage: toPublicMessage(rawMessage)
  };
}

async function getRawMessage(id) {
  const messageUrl = new URL(`https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(CONFIG.gmailUser)}/messages/${encodeURIComponent(id)}`);
  messageUrl.searchParams.set("format", "full");
  return gmailFetch(messageUrl);
}

async function gmailFetch(url, options = {}) {
  const accessToken = await getAccessToken();
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      ...(options.headers || {})
    }
  });

  const payload = await safeJson(response);
  if (!response.ok) {
    const message = payload.error && payload.error.message ? payload.error.message : "Gmail API error.";
    throw publicError(response.status, message);
  }

  return payload;
}

async function getAccessToken() {
  const now = Date.now();
  if (tokenCache.accessToken && tokenCache.expiresAt > now + 60000) {
    return tokenCache.accessToken;
  }

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CONFIG.clientId,
      client_secret: CONFIG.clientSecret,
      refresh_token: CONFIG.refreshToken,
      grant_type: "refresh_token"
    })
  });

  const payload = await safeJson(response);
  if (!response.ok) {
    const message = payload.error_description || payload.error || "Gagal refresh token Gmail.";
    throw publicError(502, message);
  }

  tokenCache.accessToken = payload.access_token;
  tokenCache.expiresAt = now + Number(payload.expires_in || 3600) * 1000;
  return tokenCache.accessToken;
}

function validateAlias(alias) {
  const expected = new RegExp(`^${escapeRegExp(CONFIG.prefix)}[0-9]+$`);
  if (!expected.test(alias)) {
    throw publicError(400, `Alias harus berbentuk ${CONFIG.prefix}<angka>.`);
  }
  return alias;
}

function validateDomain(domain) {
  const normalized = String(domain || "").trim().toLowerCase();
  if (!CONFIG.domains.includes(normalized)) {
    throw publicError(400, "Domain tidak diizinkan.");
  }
  return normalized;
}

function parseDomains(value) {
  return Array.from(new Set(String(value)
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean)));
}

function messageMatchesAlias(message, alias, domain = CONFIG.domain) {
  const fullAlias = `${alias}@${domain}`.toLowerCase();
  const headers = getHeaders(message);
  const searchableHeaders = [
    "to",
    "delivered-to",
    "x-forwarded-to",
    "x-original-to",
    "envelope-to",
    "original-recipient",
    "resent-to"
  ];

  return searchableHeaders.some((name) => {
    const value = (headers[name] || "").toLowerCase();
    return value.includes(fullAlias);
  }) || String(message.snippet || "").toLowerCase().includes(fullAlias);
}

function messageMatchesSelectedAlias(message, alias, domain = CONFIG.domain) {
  const expectedFullAlias = `${alias}@${domain}`.toLowerCase();
  if (message.publicMessage && message.publicMessage.alias) {
    return String(message.publicMessage.email || `${message.publicMessage.alias}@${domain}`).toLowerCase() === expectedFullAlias;
  }
  return messageMatchesAlias(message.rawMessage, alias, domain);
}

function toPublicMessage(message) {
  const headers = getHeaders(message);
  const date = headers.date ? new Date(headers.date) : null;

  return {
    id: message.id,
    from: headers.from || "Unknown sender",
    subject: headers.subject || "(Tanpa subject)",
    date: Number.isNaN(date && date.getTime()) || !date ? headers.date || "" : formatLocalDate(date),
    body: extractBody(message.payload) || message.snippet || "(Isi pesan kosong)",
    alias: extractAliasFromMessage(message) || ""
  };
}

function extractAliasFromMessage(message, domain = CONFIG.domain) {
  const headers = getHeaders(message);
  const values = Object.values(headers).join(" ");
  const match = values.match(new RegExp(`(${escapeRegExp(CONFIG.prefix)}[0-9]+)@${escapeRegExp(domain)}`, "i"));
  return match ? match[1].toLowerCase() : "";
}

function extractBody(payload) {
  if (!payload) {
    return "";
  }

  if (payload.mimeType === "text/plain" && payload.body && payload.body.data) {
    return decodeBase64Url(payload.body.data);
  }

  if (payload.mimeType === "text/html" && payload.body && payload.body.data) {
    return stripHtml(decodeBase64Url(payload.body.data));
  }

  if (Array.isArray(payload.parts)) {
    const plain = payload.parts.map(extractBody).find(Boolean);
    if (plain) {
      return plain;
    }
  }

  return "";
}

function getHeaders(message) {
  const headerList = message && message.payload && Array.isArray(message.payload.headers)
    ? message.payload.headers
    : [];

  return headerList.reduce((headers, item) => {
    headers[String(item.name || "").toLowerCase()] = item.value || "";
    return headers;
  }, {});
}

function decodeBase64Url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + ((4 - normalized.length % 4) % 4), "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function stripHtml(html) {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .trim();
}

function hasGmailCredentials() {
  if (CONFIG.authMode === "imap") {
    return Boolean(CONFIG.gmailAddress && CONFIG.gmailAppPassword);
  }
  return Boolean(CONFIG.clientId && CONFIG.clientSecret && CONFIG.refreshToken);
}

function ensureMailboxConfigured() {
  if (!hasGmailCredentials()) {
    const message = CONFIG.authMode === "imap"
      ? "Backend belum punya credential IMAP Gmail. Isi GMAIL_ADDRESS dan GMAIL_APP_PASSWORD di file .env."
      : "Backend belum punya credential Gmail API. Isi GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, dan GMAIL_REFRESH_TOKEN di file .env.";
    throw publicError(503, message);
  }
}

async function listInboxViaImap(alias, domain = CONFIG.domain) {
  const fullAlias = `${alias}@${domain}`;
  const manualIds = getManualUidsForAlias(alias);
  const aliasIds = await curlSearchAlias(fullAlias);
  const ids = Array.from(new Set([...manualIds, ...aliasIds])).sort((a, b) => a - b);
  const newestFirst = ids.slice(-CONFIG.maxResults).reverse();
  const messages = [];

  for (const uid of newestFirst) {
    const raw = await curlFetchRaw(uid);
    const detected = detectAliasForRawMessage(raw, uid, domain);
    if (detected.alias === alias && detected.domain === domain) {
      const message = await toPublicRawMessage(String(uid), raw, "", {
        previewOnly: true,
        aliasOverride: detected.alias,
        domainOverride: detected.domain
      });
      messages.push(message);
    }
  }

  return messages.sort((a, b) => new Date(b.rawDate || 0) - new Date(a.rawDate || 0)).map(stripRawDate);
}

async function diagnoseImap() {
  try {
    await curlImap(["--request", "NOOP"]);
    return { ok: true, steps: ["curl-imap:ok"] };
  } catch (error) {
    return {
      ok: false,
      steps: ["curl-imap:failed"],
      error: error.publicMessage || error.message
    };
  }
}

async function curlSearchAlias(fullAlias) {
  const requests = [
    `UID SEARCH TO "${fullAlias}"`,
    `UID SEARCH TEXT "${fullAlias}"`
  ];
  const ids = new Set();

  for (const request of requests) {
    const output = await curlImap(["--request", request]);
    const match = output.match(/\* SEARCH\s+([0-9\s]*)/i);
    if (!match) {
      continue;
    }

    match[1].trim().split(/\s+/).filter(Boolean).forEach((id) => ids.add(Number(id)));
  }

  return Array.from(ids).filter(Number.isFinite).sort((a, b) => a - b);
}

async function curlSearchRecent() {
  const output = await curlImap(["--request", "UID SEARCH ALL"]);
  const match = output.match(/\* SEARCH\s+([0-9\s]*)/i);
  if (!match) {
    return [];
  }

  const scanLimit = Number(process.env.IMAP_SCAN_LIMIT || 4);
  return match[1]
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
    .slice(-scanLimit);
}

async function curlFetchRaw(uid) {
  return curlImap([], `imaps://imap.gmail.com/${encodeURIComponent(process.env.IMAP_MAILBOX || "INBOX")}/;UID=${uid}`);
}

function curlImap(extraArgs = [], customUrl = null) {
  const user = CONFIG.gmailAddress;
  const pass = CONFIG.gmailAppPassword.replace(/\s+/g, "");
  const url = customUrl || `imaps://${process.env.IMAP_HOST || "imap.gmail.com"}/${encodeURIComponent(process.env.IMAP_MAILBOX || "INBOX")}`;
  const args = [
    "--silent",
    "--show-error",
    "--ssl-reqd",
    "--connect-timeout",
    String(Math.ceil(Number(process.env.IMAP_TIMEOUT_MS || 12000) / 1000)),
    "--max-time",
    String(Math.ceil(Number(process.env.IMAP_OPERATION_TIMEOUT_MS || 20000) / 1000)),
    "--url",
    url,
    "--user",
    `${user}:${pass}`,
    ...extraArgs
  ];

  const curlBinary = process.env.CURL_BIN || (process.platform === "win32" ? "curl.exe" : "curl");

  logDebug(`curl:start ${curlBinary} ${extraArgs.join(" ") || "FETCH"} ${customUrl ? "custom-url" : "mailbox-url"}`);
  return new Promise((resolve, reject) => {
    execFile(curlBinary, args, {
      windowsHide: true,
      timeout: Number(process.env.IMAP_OPERATION_TIMEOUT_MS || 20000),
      maxBuffer: 1024 * 1024 * 8
    }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === "ENOENT") {
          const installHint = process.platform === "win32"
            ? "curl.exe tidak ditemukan. Pastikan Windows curl tersedia di PATH, atau set CURL_BIN di .env."
            : "curl tidak ditemukan di server. Install dengan: sudo apt update && sudo apt install -y curl";
          logDebug(`curl:error ${installHint}`);
          reject(publicError(502, installHint));
          return;
        }
        const detail = String(stderr || error.message || "").trim();
        logDebug(`curl:error ${detail}`);
        reject(publicError(502, detail || "Gagal menjalankan curl IMAP."));
        return;
      }
      logDebug(`curl:ok bytes=${stdout.length}`);
      resolve(stdout);
    });
  });
}

async function getMessageViaImap(id) {
  if (!/^[0-9]+$/.test(id)) {
    throw publicError(400, "ID pesan IMAP tidak valid.");
  }

  const raw = await curlFetchRaw(Number(id));
  return {
    rawMessage: raw,
    publicMessage: stripRawDate(await toPublicRawMessage(String(id), raw))
  };
}

function withTimeout(promise, timeoutMs, message) {
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(publicError(504, message)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}

class SimpleImapClient {
  constructor() {
    this.host = process.env.IMAP_HOST || "imap.gmail.com";
    this.port = Number(process.env.IMAP_PORT || 993);
    this.timeoutMs = Number(process.env.IMAP_TIMEOUT_MS || 12000);
    this.socket = null;
    this.buffer = "";
    this.tagIndex = 1;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const socket = tls.connect({
        host: this.host,
        port: this.port,
        servername: this.host,
        rejectUnauthorized: true
      });

      this.socket = socket;
      socket.setEncoding("utf8");
      socket.setTimeout(this.timeoutMs);

      const cleanup = () => {
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("timeout", onTimeout);
      };

      const onData = (chunk) => {
        this.buffer += chunk;
        if (this.buffer.includes("\r\n")) {
          cleanup();
          if (/^\* OK/i.test(this.buffer)) {
            resolve();
          } else {
            reject(publicError(502, "Greeting Gmail IMAP tidak valid."));
          }
        }
      };

      const onError = (error) => {
        cleanup();
        reject(publicError(502, `Gagal konek ke Gmail IMAP: ${error.message}`));
      };

      const onTimeout = () => {
        cleanup();
        socket.destroy();
        reject(publicError(504, "Timeout konek ke Gmail IMAP."));
      };

      socket.on("data", onData);
      socket.on("error", onError);
      socket.on("timeout", onTimeout);
    });
  }

  async login(user, pass) {
    await this.command(`LOGIN ${quoteImap(user)} ${quoteImap(pass)}`);
  }

  async select(mailbox) {
    await this.command(`SELECT ${quoteMailbox(mailbox)}`);
  }

  async searchAlias(fullAlias) {
    const queries = [
      `UID SEARCH TO ${quoteImap(fullAlias)}`,
      `UID SEARCH HEADER Delivered-To ${quoteImap(fullAlias)}`,
      `UID SEARCH HEADER X-Forwarded-To ${quoteImap(fullAlias)}`,
      `UID SEARCH HEADER X-Original-To ${quoteImap(fullAlias)}`,
      `UID SEARCH HEADER Envelope-To ${quoteImap(fullAlias)}`
    ];
    const ids = new Set();

    for (const query of queries) {
      const response = await this.command(query);
      const matches = response.match(/^\* SEARCH\s+(.+)$/im);
      if (!matches) {
        continue;
      }
      matches[1].trim().split(/\s+/).filter(Boolean).forEach((id) => ids.add(Number(id)));
    }

    return Array.from(ids).filter(Number.isFinite).sort((a, b) => a - b);
  }

  async fetchRaw(uid) {
    const response = await this.command(`UID FETCH ${uid} BODY.PEEK[]`);
    const literalMatch = response.match(/\{(\d+)\}\r\n([\s\S]*)\r\nA\d+ OK/i);
    if (!literalMatch) {
      throw publicError(404, "Pesan tidak ditemukan atau tidak bisa dibaca.");
    }
    return literalMatch[2];
  }

  async logout() {
    if (!this.socket || this.socket.destroyed) {
      return;
    }
    try {
      await this.command("LOGOUT");
    } finally {
      this.socket.destroy();
    }
  }

  close() {
    if (this.socket && !this.socket.destroyed) {
      this.socket.destroy();
    }
  }

  command(commandText) {
    if (!this.socket || this.socket.destroyed) {
      throw publicError(502, "Koneksi IMAP tidak aktif.");
    }

    const tag = `A${String(this.tagIndex++).padStart(4, "0")}`;
    this.buffer = "";
    this.socket.write(`${tag} ${commandText}\r\n`);

    return new Promise((resolve, reject) => {
      const socket = this.socket;
      const cleanup = () => {
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("timeout", onTimeout);
      };

      const onData = (chunk) => {
        this.buffer += chunk;
        const donePattern = new RegExp(`\\r\\n${tag} (OK|NO|BAD)`, "i");
        const atStartPattern = new RegExp(`^${tag} (OK|NO|BAD)`, "i");
        if (!donePattern.test(this.buffer) && !atStartPattern.test(this.buffer)) {
          return;
        }

        cleanup();
        if (new RegExp(`${tag} OK`, "i").test(this.buffer)) {
          resolve(this.buffer);
        } else {
          reject(publicError(502, cleanImapError(this.buffer)));
        }
      };

      const onError = (error) => {
        cleanup();
        reject(publicError(502, `Error koneksi IMAP: ${error.message}`));
      };

      const onTimeout = () => {
        cleanup();
        socket.destroy();
        reject(publicError(504, `Timeout menjalankan IMAP command: ${commandText.split(" ")[0]}`));
      };

      socket.on("data", onData);
      socket.on("error", onError);
      socket.on("timeout", onTimeout);
    });
  }
}

async function toPublicRawMessage(id, raw, selectedAlias = "", options = {}) {
  let simpleParser;
  try {
    ({ simpleParser } = require("mailparser"));
  } catch {
    throw publicError(500, "Dependency parser email belum terpasang. Jalankan npm install, lalu restart server.");
  }

  const parsed = await simpleParser(raw);
  const rawDate = parsed.date || new Date();
  const detected = options.aliasOverride
    ? { alias: options.aliasOverride, domain: options.domainOverride || CONFIG.domain }
    : extractAliasFromParsedHeaders(parsed.headers) || extractAliasFromRawHeaders(raw) || { alias: selectedAlias, domain: CONFIG.domain };
  const alias = detected.alias || selectedAlias;
  const domain = detected.domain || CONFIG.domain;

  const body = parsed.text || stripHtml(parsed.html || "") || "(Isi pesan kosong)";

  return {
    id,
    from: parsed.from ? parsed.from.text : "Unknown sender",
    subject: parsed.subject || "(Tanpa subject)",
    date: formatLocalDate(new Date(rawDate)),
    rawDate: new Date(rawDate).toISOString(),
    body: options.previewOnly ? `${body.slice(0, 420)}${body.length > 420 ? "..." : ""}` : body,
    alias,
    domain,
    email: alias ? `${alias}@${domain}` : ""
  };
}

function quoteImap(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

function quoteMailbox(value) {
  return quoteImap(value || "INBOX");
}

function cleanImapError(response) {
  const line = String(response).split(/\r?\n/).find((item) => /^A\d+ (NO|BAD)/i.test(item));
  return line || "Gmail IMAP menolak perintah.";
}

function extractAliasFromText(value, domain = null) {
  const domainPattern = domain
    ? escapeRegExp(domain)
    : CONFIG.domains.map(escapeRegExp).join("|");
  const match = String(value).match(new RegExp(`(${escapeRegExp(CONFIG.prefix)}[0-9]+)@(${domainPattern})`, "i"));
  return match ? {
    alias: match[1].toLowerCase(),
    domain: match[2].toLowerCase()
  } : null;
}

function extractAliasFromParsedHeaders(headers) {
  const preferredHeaders = [
    "to",
    "delivered-to",
    "x-forwarded-to",
    "x-original-to",
    "envelope-to",
    "original-recipient",
    "resent-to"
  ];

  for (const name of preferredHeaders) {
    const value = headers.get(name);
    const found = extractAliasFromText(value || "");
    if (found) {
      return found;
    }
  }

  return null;
}

function extractAliasFromRawHeaders(raw) {
  const headers = parseRawHeaders(raw);
  const preferredHeaders = [
    "to",
    "delivered-to",
    "x-forwarded-to",
    "x-original-to",
    "envelope-to",
    "original-recipient",
    "resent-to"
  ];

  for (const name of preferredHeaders) {
    const found = extractAliasFromText(headers[name] || "");
    if (found) {
      return found;
    }
  }

  return null;
}

function rawMessageMatchesAlias(raw, alias) {
  const headers = parseRawHeaders(raw);
  const fullAlias = `${alias}@${CONFIG.domain}`.toLowerCase();
  const preferredHeaders = [
    "to",
    "delivered-to",
    "x-forwarded-to",
    "x-original-to",
    "envelope-to",
    "original-recipient",
    "resent-to"
  ];

  return preferredHeaders.some((name) => String(headers[name] || "").toLowerCase().includes(fullAlias));
}

function rawMessageContainsFullAlias(raw, fullAlias) {
  return String(raw).toLowerCase().includes(String(fullAlias).toLowerCase());
}

function detectAliasForRawMessage(raw, uid, domain = null) {
  return getManualAliasForUid(uid)
    || extractAliasFromRawHeaders(raw)
    || extractAliasFromText(raw)
    || { alias: "", domain: domain || CONFIG.domain };
}

function getManualAliasForUid(uid) {
  const uidText = String(uid);
  for (const [alias, uids] of MANUAL_ALIAS_UIDS.entries()) {
    if (uids.has(uidText)) {
      return { alias, domain: CONFIG.domain };
    }
  }

  return null;
}

function manualUidMatchesAlias(uid, alias) {
  const manual = MANUAL_ALIAS_UIDS.get(alias.toLowerCase());
  return manual ? manual.has(String(uid)) : false;
}

function getManualUidsForAlias(alias) {
  const manual = MANUAL_ALIAS_UIDS.get(alias.toLowerCase());
  return manual ? Array.from(manual).map(Number).filter(Number.isFinite) : [];
}

function parseManualAliasUids(value) {
  const map = new Map();
  String(value).split(/[;,]/).map((item) => item.trim()).filter(Boolean).forEach((entry) => {
    const [alias, uidList] = entry.split(":");
    if (!alias || !uidList) {
      return;
    }

    const normalizedAlias = alias.toLowerCase();
    const uids = new Set(uidList.split("|").map((uid) => uid.trim()).filter(Boolean));
    map.set(normalizedAlias, uids);
  });
  return map;
}

function parseRawHeaders(raw) {
  const headerBlock = String(raw).split(/\r?\n\r?\n/)[0] || "";
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const headers = {};

  for (const line of unfolded.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) {
      continue;
    }

    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    headers[name] = headers[name] ? `${headers[name]} ${value}` : value;
  }

  return headers;
}

function stripRawDate(message) {
  const { rawDate, ...publicMessage } = message;
  return publicMessage;
}

function sendFile(res, filePath, contentType) {
  fs.readFile(filePath, (error, content) => {
    if (error) {
      return sendJson(res, 404, { error: "File not found" });
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store"
    });
    res.end(content);
  });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(payload));
}

function sendEmpty(res, statusCode) {
  res.writeHead(statusCode, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end();
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text);
  } catch {
    throw publicError(400, "Body JSON tidak valid.");
  }
}

function saveEnv(values) {
  const orderedKeys = [
    "PORT",
    "ALLOWED_DOMAIN",
    "ALIAS_PREFIX",
    "EMAIL_AUTH_MODE",
    "GMAIL_ADDRESS",
    "GMAIL_APP_PASSWORD",
    "IMAP_HOST",
    "IMAP_PORT",
    "IMAP_SECURE",
    "IMAP_MAILBOX",
    "GMAIL_SEARCH_WINDOW",
    "MAX_RESULTS",
    "INCLUDE_SPAM_TRASH"
  ];

  const content = orderedKeys
    .filter((key) => Object.prototype.hasOwnProperty.call(values, key))
    .map((key) => `${key}=${values[key]}`)
    .join("\n") + "\n";

  fs.writeFileSync(path.join(__dirname, ".env"), content, "utf8");
}

async function safeJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

function publicError(statusCode, publicMessage) {
  const error = new Error(publicMessage);
  error.statusCode = statusCode;
  error.publicMessage = publicMessage;
  return error;
}

function logDebug(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  fs.appendFile(path.join(__dirname, "server.debug.log"), line, () => {});
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function formatLocalDate(date) {
  const formatter = new Intl.DateTimeFormat("id-ID", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Jakarta"
  });
  return formatter.format(date).replace(",", "");
}

function maskEmail(email) {
  const [name, domain] = String(email).split("@");
  if (!domain) {
    return email;
  }
  return `${name.slice(0, 2)}***@${domain}`;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
