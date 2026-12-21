const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const { spawn } = require("child_process");
const readline = require("readline");
const fs = require("fs");
const dotenv = require("dotenv");
const {
  safePsString,
  buildTtsSegments,
  parseTiktokCookies,
  createShareSpamCheck,
  createBlocklist,
  giftSoundKey,
  giftPhrase,
  retryDelayMs,
} = require("./helpers.cjs");

// Project .env for development; the installed app reads .env from its
// user-data folder (%APPDATA%\NovaNova), since secrets are never bundled.
// dotenv never overwrites a value already set, so the first file wins.
dotenv.config({ path: path.join(__dirname, ".env") });
dotenv.config({ path: path.join(app.getPath("userData"), ".env") });
process.env["ELECTRON_DISABLE_SECURITY_WARNINGS"] = "true";

let TTS_VOICE = "Microsoft Zira Desktop";
let speechQueue = [];
let isSpeaking = false;
let isMuted = false;

// Long-running PowerShell process that speaks one request per line of
// stdin and prints "DONE" after each. Spawning a fresh PowerShell per
// chat message (the old approach) adds well over half a second of
// startup overhead each time, which let the speech queue fall behind
// during busy chat and silently drop messages (see enqueueSpeech).
// Keeping one process alive removes that overhead almost entirely.
const TTS_SERVER_SCRIPT =
  "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; " +
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
  "Add-Type -AssemblyName System.Speech; " +
  "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
  "$currentVoice = $null; " +
  "while ($true) { " +
  "  $line = [Console]::In.ReadLine(); " +
  "  if ($null -eq $line) { break }; " +
  "  if ($line) { " +
  "    try { " +
  "      $req = $line | ConvertFrom-Json; " +
  "      if ($req.voice -and $req.voice -ne $currentVoice) { " +
  "        try { $s.SelectVoice($req.voice); $currentVoice = $req.voice } catch {} " +
  "      }; " +
  "      $pb = New-Object System.Speech.Synthesis.PromptBuilder; " +
  "      foreach ($seg in $req.segments) { " +
  "        if ($seg.p) { $pb.AppendTextWithPronunciation($seg.t, $seg.p) } " +
  "        else { $pb.AppendText($seg.t) } " +
  "      }; " +
  "      $s.Speak($pb); " +
  "    } catch {} " +
  "  }; " +
  "  Write-Output 'DONE'; " +
  "}";

let ttsProcess = null;
let ttsDoneQueue = [];

function startTtsProcess() {
  const proc = spawn(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", TTS_SERVER_SCRIPT],
    { stdio: ["pipe", "pipe", "pipe"] }
  );
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    if (line.trim() === "DONE") {
      const resolve = ttsDoneQueue.shift();
      if (resolve) resolve();
    }
  });
  proc.stderr.on("data", () => {});
  // A write that lands just as PowerShell exits fails with EPIPE; without a
  // listener that error would crash the app. The exit handler cleans up.
  proc.stdin.on("error", () => {});
  proc.on("exit", () => {
    if (ttsProcess === proc) ttsProcess = null;
    const pending = ttsDoneQueue;
    ttsDoneQueue = [];
    pending.forEach((resolve) => resolve());
  });
  proc.on("error", (err) => {
    console.error("TTS process error:", err);
  });
  return proc;
}

function getTtsProcess() {
  if (!ttsProcess) ttsProcess = startTtsProcess();
  return ttsProcess;
}

function speak(text) {
  return new Promise((resolve) => {
    const safe = safePsString(text);
    if (!safe) { resolve(); return; }
    const payload = JSON.stringify({ voice: TTS_VOICE, segments: buildTtsSegments(safe) });
    try {
      const proc = getTtsProcess();
      ttsDoneQueue.push(resolve);
      proc.stdin.write(payload + "\n");
    } catch (err) {
      console.error("TTS Error:", err);
      resolve();
    }
  });
}

async function processQueue() {
  if (isSpeaking || speechQueue.length === 0) return;
  isSpeaking = true;
  try {
    const item = speechQueue.shift();
    if (item) await speak(item);
  } catch (err) {
    console.error("processQueue error:", err);
  } finally {
    isSpeaking = false;
    processQueue();
  }
}

const SPEECH_QUEUE_MAX = 30;

function enqueueSpeech(text) {
  if (isMuted) return;
  if (speechQueue.length >= SPEECH_QUEUE_MAX) {
    speechQueue.splice(0, speechQueue.length - (SPEECH_QUEUE_MAX - 1));
  }
  speechQueue.push(text);
  processQueue();
}

const nameOf = (data) => data.nickname || data.uniqueId || "viewer";

let blocklist = createBlocklist();

// Name to say aloud for a viewer, or null when nothing about them may be
// spoken (blocked user). A name containing a blocked word becomes "someone".
function spokenNameFor(data) {
  if (blocklist.isBlockedUser(data)) return null;
  const name = safePsString(nameOf(data)) || data.uniqueId || "someone";
  return blocklist.hasBlockedWord(name) ? "someone" : name;
}

function sendTo(win, channel, payload) {
  if (!win.isDestroyed()) win.webContents.send(channel, payload);
}

// Viewers drop these compliment call-outs a lot; answer with a
// follow nudge instead of reading the raw slang back out loud.
const COMPLIMENT_REGEX = /\bg+y+a+t+\b|\bcakes?\b|\bo+u*\s*shi+\b/i;

// Registers the TikTok event handlers on a connection. Called once per
// session and reused across reconnects, so the dedupe and share-spam state
// survive TikTok replaying recent messages after a reconnect.
function createEventHandlers(win, username) {
  const send = (type, fields) => sendTo(win, "tiktok-event", { type, ...fields });
  const complimentReply = `Please follow ${username} and thanks for the compliments.`;

  const seenMsgIds = new Set();
  function seen(data) {
    const id = String(data.msgId || "");
    if (!id) return false;
    if (seenMsgIds.has(id)) return true;
    seenMsgIds.add(id);
    if (seenMsgIds.size > 3000) seenMsgIds.delete(seenMsgIds.values().next().value);
    return false;
  }

  const isShareSpam = createShareSpamCheck();

  return function attach(connection) {
    connection.on("chat", (data) => {
      if (seen(data)) return;
      const user = nameOf(data);
      const msg = data.content || data.comment || data.text || "";
      if (!msg) return;
      const ttsName = spokenNameFor(data);
      const silenced = !ttsName || blocklist.hasBlockedWord(msg);
      send("chat", { user, message: `${user}: ${msg}`, silenced });
      if (silenced) return;
      if (COMPLIMENT_REGEX.test(msg)) {
        enqueueSpeech(complimentReply);
        return;
      }
      const ttsMsg = safePsString(msg);
      enqueueSpeech(ttsMsg ? `${ttsName} says ${ttsMsg}` : `${ttsName} sent a message`);
    });

    connection.on("like", (data) => {
      if (seen(data)) return;
      const user = nameOf(data);
      const total = data.total || data.totalLikeCount || data.likeCount || 0;
      send("like", { user, message: `${user} liked`, likes: total });
    });

    connection.on("member", (data) => {
      if (seen(data)) return;
      const user = nameOf(data);
      send("member", { user, message: `${user} joined!` });
    });

    connection.on("social", (data) => {
      const displayType = (data.displayType || "").toLowerCase();
      const key = (data.key || "").toLowerCase();
      const isFollow = displayType.includes("follow") || key.includes("follow");
      const isShare = displayType.includes("share") || key.includes("share");
      if ((!isFollow && !isShare) || seen(data)) return;

      const user = nameOf(data);
      const ttsName = spokenNameFor(data);
      if (isFollow) {
        send("follow", { user, message: `${user} followed!` });
        if (ttsName) enqueueSpeech(`Thank you ${ttsName} for the follow!`);
      } else {
        const spam = isShareSpam(data.uniqueId || user);
        send("share", { user, message: `${user} shared!`, spam });
        if (!spam && ttsName) enqueueSpeech(`Thank you ${ttsName} for the share!`);
      }
    });

    connection.on("gift", (data) => {
      if (seen(data)) return;
      // Streakable gifts (giftType 1) fire while the streak runs and once
      // more at the end with repeatEnd: true. Only handle that final event.
      if (data.giftType === 1 && !data.repeatEnd) return;
      const user = nameOf(data);
      const count = data.repeatCount || 1;
      send("gift", {
        user,
        message: `${user} sent ${data.giftName || "a gift"} x${count}`,
        soundKey: giftSoundKey(count, data.diamondCount),
      });
      const ttsName = spokenNameFor(data);
      if (ttsName) {
        enqueueSpeech(`Thank you ${ttsName} for ${giftPhrase(count, safePsString(data.giftName))}!`);
      }
    });

    connection.on("error", (err) => {
      console.error("TikTok connection error:", err);
      send("error", { message: `Connection error: ${err.message || err}` });
    });
  };
}

// A session runs from Connect until Disconnect, the stream ending, or
// giving up. Inside it, a failed or dropped connection is retried
// (5s, 10s, 20s, then every 30s) for up to 10 minutes. That also lets you
// press Connect before going live.
const RETRY_WINDOW_MS = 10 * 60 * 1000;
let session = null;

function startSession(win, username) {
  endSession();
  session = {
    win,
    username,
    attachHandlers: createEventHandlers(win, username),
    connection: null,
    retryTimer: null,
    attempt: 0,
    retryingSince: null,
    wasConnected: false,
  };
  openConnection(session);
}

function closeConnection(s) {
  if (!s.connection) return;
  try { s.connection.removeAllListeners(); } catch (e) {}
  try { s.connection.disconnect(); } catch (e) {}
  s.connection = null;
}

// Ends the session without telling the page; callers send the status.
function endSession() {
  const s = session;
  session = null;
  speechQueue = [];
  if (!s) return;
  clearTimeout(s.retryTimer);
  closeConnection(s);
}

async function openConnection(s) {
  let connection = null;
  try {
    const { WebcastPushConnection } = await import("tiktok-live-connector/legacy");
    if (session !== s) return;

    connection = new WebcastPushConnection(s.username, {
      authenticateWs: true,
      signApiKey: process.env.EULER_API_KEY || undefined,
      session: {
        cookie: {
          type: "cookie",
          value: parseTiktokCookies(process.env.TIKTOK_COOKIES),
        },
      },
    });
    s.connection = connection;
    s.attachHandlers(connection);

    connection.on("streamEnd", () => {
      if (session !== s) return;
      endSession();
      sendTo(s.win, "tiktok-event", { type: "info", message: "The LIVE has ended." });
      sendTo(s.win, "tiktok-status", { connected: false });
    });
    connection.on("disconnected", () => {
      if (session === s && s.connection === connection) scheduleRetry(s, "TikTok closed the connection");
    });

    await connection.connect();
    // Disconnected, reconnected or retrying while this connection was opening.
    if (session !== s || s.connection !== connection) {
      try { connection.disconnect(); } catch (e) {}
      return;
    }
    s.attempt = 0;
    s.retryingSince = null;
    s.wasConnected = true;
    sendTo(s.win, "tiktok-status", { connected: true });
    console.log(`Connected to @${s.username}'s live`);
  } catch (err) {
    if (session !== s || s.connection !== connection) return;
    console.error("Connect error:", err);
    scheduleRetry(s, err.message || String(err));
  }
}

function scheduleRetry(s, reason) {
  if (s.retryTimer) return; // a retry is already pending
  closeConnection(s);
  s.retryingSince ??= Date.now();

  if (Date.now() - s.retryingSince > RETRY_WINDOW_MS) {
    endSession();
    sendTo(s.win, "tiktok-event", {
      type: "error",
      message: `Gave up after 10 minutes of retrying. Last error: ${reason}`,
    });
    sendTo(s.win, "tiktok-status", { connected: false });
    return;
  }

  s.attempt += 1;
  if (s.attempt === 1) {
    sendTo(s.win, "tiktok-event", {
      type: "info",
      message: s.wasConnected
        ? `Connection lost (${reason}). Reconnecting...`
        : `Couldn't connect (${reason}). Retrying...`,
    });
  }
  sendTo(s.win, "tiktok-status", { connected: false, retrying: true, attempt: s.attempt });
  s.retryTimer = setTimeout(() => {
    s.retryTimer = null;
    if (session === s) openConnection(s);
  }, retryDelayMs(s.attempt));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.resolve(__dirname, "preload.js"),
    },
  });

  if (!app.isPackaged) {
    win.loadURL("http://localhost:5173");
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(__dirname, "dist", "index.html"));
  }
}

ipcMain.on("speak-text", (_event, text) => enqueueSpeech(text));
ipcMain.handle("read-sound", async (_event, filePath) => {
  // Only ever hand audio files to the page, never arbitrary files.
  if (!/\.(mp3|wav)$/i.test(String(filePath))) return null;
  try {
    const fullPath = path.isAbsolute(filePath) ? filePath : path.join(__dirname, filePath);
    return await fs.promises.readFile(fullPath);
  } catch (e) {
    console.error("Sound file not found:", e.message);
    return null;
  }
});
ipcMain.on("set-voice", (_event, voice) => {
  if (voice === "Zira") TTS_VOICE = "Microsoft Zira Desktop";
  if (voice === "David") TTS_VOICE = "Microsoft David Desktop";
});
ipcMain.on("set-mute", (_event, value) => {
  isMuted = !!value;
  if (isMuted) speechQueue = [];
});

ipcMain.on("connect-tiktok", (event, username) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && username) {
    console.log(`Connecting to @${username}...`);
    startSession(win, username);
  } else if (win) {
    win.webContents.send("tiktok-event", {
      type: "error",
      message: "Please enter a TikTok username.",
    });
  }
});

ipcMain.on("disconnect-tiktok", (event) => {
  endSession();
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) sendTo(win, "tiktok-status", { connected: false });
});

ipcMain.on("set-blocklist", (_event, list) => {
  blocklist = createBlocklist(list || {});
});

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  if (ttsProcess) ttsProcess.kill();
});
