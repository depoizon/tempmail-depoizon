"use strict";

const fs = require("fs");
const path = require("path");

loadDotEnv(path.join(__dirname, ".env"));

async function main() {
  const config = {
    mode: process.env.EMAIL_AUTH_MODE || "imap",
    email: process.env.GMAIL_ADDRESS || "",
    appPassword: (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, ""),
    host: process.env.IMAP_HOST || "imap.gmail.com",
    port: Number(process.env.IMAP_PORT || 993),
    mailbox: process.env.IMAP_MAILBOX || "INBOX"
  };

  console.log("Setup check");
  console.log(`- EMAIL_AUTH_MODE: ${config.mode}`);
  console.log(`- GMAIL_ADDRESS: ${maskEmail(config.email)}`);
  console.log(`- GMAIL_APP_PASSWORD: ${config.appPassword ? `SET length=${config.appPassword.length}` : "EMPTY"}`);
  console.log(`- IMAP: ${config.host}:${config.port} mailbox=${config.mailbox}`);

  if (config.mode !== "imap") {
    console.log("- IMAP check skipped because EMAIL_AUTH_MODE is not imap.");
    return;
  }

  if (!config.email || !config.appPassword) {
    console.log("Result: NOT READY. Isi GMAIL_ADDRESS dan GMAIL_APP_PASSWORD di .env.");
    process.exitCode = 1;
    return;
  }

  let ImapFlow;
  try {
    ({ ImapFlow } = require("imapflow"));
  } catch {
    console.log("Result: NOT READY. Jalankan npm install dulu.");
    process.exitCode = 1;
    return;
  }

  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: true,
    auth: {
      user: config.email,
      pass: config.appPassword
    },
    logger: false
  });

  try {
    await client.connect();
    const lock = await client.getMailboxLock(config.mailbox);
    lock.release();
    await client.logout();
    console.log("Result: READY. Gmail IMAP login berhasil.");
  } catch (error) {
    console.log(`Result: FAILED. ${error.message}`);
    process.exitCode = 1;
  }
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

    process.env[key] = value;
  }
}

function maskEmail(email) {
  const [name, domain] = String(email).split("@");
  if (!domain) {
    return email || "(empty)";
  }
  return `${name.slice(0, 2)}***@${domain}`;
}

main();
