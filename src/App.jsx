import { useEffect, useRef, useState } from "react";
import "@fortawesome/fontawesome-free/css/fontawesome.min.css";
import "@fortawesome/fontawesome-free/css/solid.min.css";
import "./App.css";
import { milestoneAtOrBelow } from "./milestone.js";

const EVENT_ICONS = {
  chat: "fa-comment",
  gift: "fa-gift",
  follow: "fa-user-plus",
  like: "fa-heart",
  error: "fa-exclamation-circle",
  share: "fa-share",
  member: "fa-user",
  info: "fa-info-circle",
};

const CELEBRATORY_WORDS = [
  "Amazing",
  "Spectacular",
  "Fantastic",
  "Exciting",
  "Awesome",
  "Brilliant",
  "Incredible",
  "Outstanding",
  "Wonderful",
  "Epic",
];

const DEFAULT_SOUNDS = {
  smallGift: "sounds/small-gift.mp3",
  bigGift: "sounds/big-gift.mp3",
  multiGift: "sounds/multi-gift.mp3",
  follow: "sounds/follow.mp3",
  share: "sounds/share.mp3",
};

// Fake TikTok events for the test buttons. They run through the same
// handler as real events; `speak` stands in for the speech main.cjs adds.
const TEST_EVENTS = [
  {
    label: "Test Chat",
    icon: "fa-comment",
    event: { type: "chat", user: "User123", message: "User123: Hello World!" },
    speak: "User123 says Hello World!",
  },
  {
    label: "Test Small Gift",
    icon: "fa-gift",
    event: { type: "gift", user: "User456", message: "User456 sent Rose x1", soundKey: "smallGift" },
    speak: "Thank you User456 for the Rose!",
  },
  {
    label: "Test Big Gift",
    icon: "fa-gifts",
    event: { type: "gift", user: "User789", message: "User789 sent Lion x1", soundKey: "bigGift" },
    speak: "Thank you User789 for the Lion!",
  },
  {
    label: "Test Multi Gift",
    icon: "fa-gifts",
    event: { type: "gift", user: "User999", message: "User999 sent Rose x10", soundKey: "multiGift" },
    speak: "Thank you User999 for 10 Roses!",
  },
  {
    label: "Test Like",
    icon: "fa-thumbs-up",
    event: { type: "like", user: "User321", message: "User321 liked" },
  },
  {
    label: "Test Follow",
    icon: "fa-user-plus",
    event: { type: "follow", user: "User654", message: "User654 followed!" },
    speak: "Thank you User654 for the follow!",
  },
  {
    label: "Test Share",
    icon: "fa-share",
    event: { type: "share", user: "User111", message: "User111 shared!" },
    speak: "Thank you User111 for the share!",
  },
];

const PAGES = [
  { page: "home", icon: "fa-home", label: "Home" },
  { page: "about", icon: "fa-info-circle", label: "About" },
  { page: "settings", icon: "fa-cog", label: "Settings" },
];

function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (hours || minutes) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(" ");
}

function Drawer({ isOpen, onClose, onNavigate }) {
  return (
    <>
      <div
        className={`overlay ${isOpen ? "show" : ""}`}
        onClick={onClose}
      ></div>

      <div className={`drawer ${isOpen ? "open" : ""}`}>
        <button className="drawer-close" onClick={onClose}>
          <i className="fas fa-times"></i>
        </button>
        <nav>
          {PAGES.map(({ page, icon, label }) => (
            <a
              key={page}
              href="#"
              onClick={(e) => {
                e.preventDefault();
                onNavigate(page);
                onClose();
              }}
            >
              <i className={`fas ${icon}`}></i> {label}
            </a>
          ))}
        </nav>
      </div>
    </>
  );
}

function HamburgerMenu({ onNavigate }) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  return (
    <>
      <button className="hamburger" onClick={() => setDrawerOpen(true)}>
        <i className="fas fa-bars"></i>
      </button>
      <Drawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onNavigate={onNavigate}
      />
    </>
  );
}

// Stays mounted while Settings or About is open (just hidden), so the live
// session's log, counts and connection state survive page changes.
function Home({ soundConfig, hidden, onNavigate }) {
  const [events, setEvents] = useState([]);
  const [connected, setConnected] = useState(false);
  // Auto-reconnect attempt number from main.cjs; 0 when not retrying.
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [voice, setVoice] = useState("Zira");
  const [muted, setMuted] = useState(false);
  const [username, setUsername] = useState(
    () => localStorage.getItem("tiktokUsername") || "greyvoth"
  );
  const [error, setError] = useState(null);

  const [likeCount, setLikeCount] = useState(0);
  const [followCount, setFollowCount] = useState(0);
  const [shareCount, setShareCount] = useState(0);
  const [chatCount, setChatCount] = useState(0);

  const [recentFollowers, setRecentFollowers] = useState([]);
  const [showTests, setShowTests] = useState(true);
  const [showSummary, setShowSummary] = useState(false);
  const [sessionDuration, setSessionDuration] = useState(0);
  const sessionStartRef = useRef(null);
  const lastMilestoneRef = useRef(null);

  async function playAudio(filePath) {
    if (!filePath || muted) return;
    try {
      const data = await window.electronAPI?.readSound(filePath);
      if (!data) return;
      const blob = new Blob([data], { type: "audio/mpeg" });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      audio.play();
    } catch (e) {
      console.error("Audio error:", e);
    }
  }

  // Likes arrive in batches, so announce any milestone the total passed.
  // The first total after connecting only sets the starting point, so
  // milestones from before the bot joined aren't announced.
  function announceMilestone(likes) {
    const milestone = milestoneAtOrBelow(likes);
    const last = lastMilestoneRef.current;
    if (last !== null && milestone <= last) return;
    lastMilestoneRef.current = milestone;
    if (last === null || milestone === 0) return;
    const word = CELEBRATORY_WORDS[Math.floor(Math.random() * CELEBRATORY_WORDS.length)];
    window.electronAPI?.speak(`${milestone} likes... ${word}!`);
  }

  function handleEvent(data) {
    const isSpamShare = data.type === "share" && data.spam;
    if (!isSpamShare) {
      setEvents((prev) => [data, ...prev].slice(0, 50));
    }

    switch (data.type) {
      case "error":
        setError(data.message);
        break;
      case "like":
        setLikeCount(data.likes || 0);
        announceMilestone(data.likes || 0);
        break;
      case "follow":
        setFollowCount((prev) => prev + 1);
        setRecentFollowers((prev) => [data.user, ...prev].slice(0, 5));
        playAudio(soundConfig.follow);
        break;
      case "share":
        setShareCount((prev) => prev + 1);
        if (!isSpamShare) playAudio(soundConfig.share);
        break;
      case "gift":
        playAudio(soundConfig[data.soundKey] || soundConfig.smallGift);
        break;
      case "chat":
        setChatCount((prev) => prev + 1);
        break;
    }
  }

  // The session starts when the connection succeeds, and the summary
  // only appears when a session that actually started ends. While main.cjs
  // is retrying, the session (and its counts) carries on.
  function handleStatus({ connected, retrying, attempt }) {
    setConnected(connected);
    setRetryAttempt(retrying ? attempt : 0);
    if (retrying) return;
    if (connected) {
      setError(null);
      if (!sessionStartRef.current) sessionStartRef.current = Date.now();
    } else if (sessionStartRef.current) {
      setSessionDuration(Date.now() - sessionStartRef.current);
      sessionStartRef.current = null;
      setShowSummary(true);
    }
  }

  // Subscribe once; the ref always points at this render's handlers, so
  // they see the current mute and sound settings.
  const handlersRef = useRef(null);
  handlersRef.current = { handleEvent, handleStatus };
  useEffect(() => {
    const api = window.electronAPI;
    const onEvent = api?.onTiktokEvent((d) => handlersRef.current.handleEvent(d));
    const onStatus = api?.onTiktokStatus((d) => handlersRef.current.handleStatus(d));
    return () => {
      api?.removeTiktokEvent(onEvent);
      api?.removeTiktokStatus(onStatus);
    };
  }, []);

  const runTest = ({ event, speak }) => {
    handleEvent(event.type === "like" ? { ...event, likes: likeCount + 1 } : event);
    if (speak) window.electronAPI?.speak(speak);
  };

  const toggleVoice = () => {
    const newVoice = voice === "Zira" ? "David" : "Zira";
    setVoice(newVoice);
    window.electronAPI?.setVoice(newVoice);
  };

  const toggleMute = () => {
    const newMuted = !muted;
    setMuted(newMuted);
    window.electronAPI?.setMute(newMuted);
  };

  const handleConnect = () => {
    if (!username.trim()) {
      setError("❌ Please enter a TikTok username first!");
      return;
    }
    localStorage.setItem("tiktokUsername", username.trim());
    window.electronAPI?.connectTiktok(username.trim());
    setError(null);
    setShowSummary(false);
    setLikeCount(0);
    setFollowCount(0);
    setShareCount(0);
    setChatCount(0);
    setRecentFollowers([]);
    setSessionDuration(0);
    sessionStartRef.current = null;
    lastMilestoneRef.current = null;
  };

  // main.cjs answers with a "disconnected" status, which shows the summary.
  const handleDisconnect = () => window.electronAPI?.disconnectTiktok();

  const status = connected
    ? { className: "connected", text: "Connected to TikTok" }
    : retryAttempt
      ? { className: "retrying", text: `Reconnecting... (attempt ${retryAttempt})` }
      : { className: "disconnected", text: "Disconnected" };

  const connectButton = connected
    ? { icon: "fa-check-circle", label: "Connected" }
    : retryAttempt
      ? { icon: "fa-sync fa-spin", label: "Retrying" }
      : error
      ? { icon: "fa-times-circle", label: "Failed" }
      : { icon: "fa-plug", label: "Connect" };

  return (
    <div className="App" hidden={hidden}>
      <div className="status-header">
        <div className={`status-bar ${status.className}`}>
          <i className="fas fa-circle"></i> {status.text}
        </div>
        <HamburgerMenu onNavigate={onNavigate} />
      </div>

      <h1>TikTok Live Bot</h1>

      <div className="username-input">
        <div className="username-group">
          <div className="username-row">
            <input
              type="text"
              placeholder="TikTok username (no @)"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            {/* Connected wins over error: a mid-stream error shows in the
                banner below but doesn't flip a live connection to "Failed". */}
            <button
              onClick={handleConnect}
              className={connected ? "connected" : error ? "error" : ""}
            >
              <i className={`fas ${connectButton.icon}`}></i> {connectButton.label}
            </button>
            {(connected || retryAttempt > 0) && (
              <button onClick={handleDisconnect} className="disconnect-btn">
                <i className="fas fa-plug"></i> {connected ? "Disconnect" : "Stop"}
              </button>
            )}
          </div>
          {error && <div className="error-banner attached">{error}</div>}
        </div>
      </div>

      {/* Like Counter */}
      <div className="like-counter">
        <i className="fas fa-heart"></i> Likes: {likeCount}
      </div>

      {/* Recent Followers */}
      {recentFollowers.length > 0 && (
        <div className="recent-followers">
          <span className="recent-followers-label">
            <i className="fas fa-user-plus"></i> Recent Followers
          </span>
          <ul>
            {recentFollowers.map((name, i) => (
              <li key={i}>{name}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="controls">
        <button onClick={toggleVoice}>
          <i className="fas fa-microphone"></i> Current Voice: {voice}
        </button>
        <button onClick={toggleMute}>
          {muted ? (
            <>
              <i className="fas fa-microphone-slash"></i> Unmute
            </>
          ) : (
            <>
              <i className="fas fa-microphone"></i> Mute
            </>
          )}
        </button>
      </div>

      {/* Collapsible Test Controls */}
      <h2>
        <button
          className="collapsible"
          onClick={() => setShowTests((prev) => !prev)}
        >
          <i className="fas fa-vial"></i> Test Controls
          <i
            className={`fas ${showTests ? "fa-chevron-up" : "fa-chevron-down"}`}
          ></i>
        </button>
      </h2>

      {showTests && (
        <div className="test-controls">
          {TEST_EVENTS.map((test) => (
            <button key={test.label} onClick={() => runTest(test)}>
              <i className={`fas ${test.icon}`}></i> {test.label}
            </button>
          ))}
        </div>
      )}

      <div className="events">
        {events.map((e, i) => (
          <div key={i} className={`event ${e.type}${e.silenced ? " silenced" : ""}`}>
            <i className={`fas ${EVENT_ICONS[e.type] || "fa-bell"}`}></i>{" "}
            {e.message}
            {e.silenced && <span className="event-note">not read aloud (blocklist)</span>}
          </div>
        ))}
      </div>

      {/* Session Summary Modal */}
      {showSummary && (
        <div className="modal-overlay">
          <div className="modal">
            <button
              className="modal-close"
              onClick={() => setShowSummary(false)}
            >
              <i className="fas fa-times"></i>
            </button>
            <h2><i className="fas fa-chart-bar"></i> Session Summary</h2>
            <ul>
              <li>
                <i className="fas fa-clock"></i> Duration: {formatDuration(sessionDuration)}
              </li>
              <li>
                <i className="fas fa-heart"></i> Likes: {likeCount}
              </li>
              <li>
                <i className="fas fa-user-plus"></i> New Followers: {followCount}
              </li>
              <li>
                <i className="fas fa-share"></i> Shares: {shareCount}
              </li>
              <li>
                <i className="fas fa-comment"></i> Comments: {chatCount}
              </li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function About({ onBack }) {
  return (
    <div className="sub-page">
      <button onClick={onBack}>
        <i className="fas fa-arrow-left"></i> Back
      </button>
      <h1>About</h1>
      <p>
        Hi, I'm <strong>Keith Jeter</strong> — a web/app developer, artist, and
        designer. I built this TikTok Live Bot as a free tool for creators like
        you.
      </p>
      <p>
        You're welcome to use it for free. If you'd like to support my work,
        donations are very appreciated:
      </p>
      <p>
        <a
          href="https://www.paypal.com/paypalme/greyvoth"
          target="_blank"
          rel="noopener noreferrer"
          className="donate-btn"
        >
          <i className="fas fa-heart"></i> Donate via PayPal
        </a>
      </p>
    </div>
  );
}

function Settings({ soundConfig, setSoundConfig, blocklist, setBlocklist, onBack }) {
  const handleInputChange = (key, value) => {
    setSoundConfig((prev) => ({ ...prev, [key]: value }));
  };
  const handleBlocklistChange = (key, value) => {
    setBlocklist((prev) => ({ ...prev, [key]: value }));
  };

  return (
    <div className="sub-page">
      <button onClick={onBack}>
        <i className="fas fa-arrow-left"></i> Back
      </button>
      <h1>Settings</h1>

      <div className="settings-section">
        <h3>Sound Files</h3>
        <p className="settings-tip">
          Place your custom sound files inside the <code>sounds/</code> folder
          at the root of this app. Keep them at or under{" "}
          <strong>5 seconds</strong> for best results. For fun sound downloads,
          check{" "}
          <a
            href="https://www.myinstants.com/en/index/us/"
            target="_blank"
            rel="noopener noreferrer"
          >
            MyInstants.com
          </a>
          .
        </p>
        {Object.entries(soundConfig).map(([key, value]) => (
          <div key={key} className="settings-item">
            <strong>{key}</strong>
            <input
              type="text"
              value={value}
              onChange={(e) => handleInputChange(key, e.target.value)}
            />
          </div>
        ))}
      </div>

      <div className="settings-section">
        <h3>Blocklist</h3>
        <p className="settings-tip">
          The bot never reads these aloud. Chat with a blocked word is skipped,
          and blocked users are never spoken or thanked by name. Everything
          still shows in the event log. One entry per line; case doesn&apos;t
          matter.
        </p>
        <div className="settings-item">
          <strong>Blocked words</strong>
          <textarea
            value={blocklist.words}
            placeholder={"one word or phrase per line"}
            onChange={(e) => handleBlocklistChange("words", e.target.value)}
          />
        </div>
        <div className="settings-item">
          <strong>Blocked users</strong>
          <textarea
            value={blocklist.users}
            placeholder={"@username or display name, one per line"}
            onChange={(e) => handleBlocklistChange("users", e.target.value)}
          />
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState("home");
  const [soundConfig, setSoundConfig] = useState(() => {
    const saved = localStorage.getItem("soundConfig");
    return saved ? JSON.parse(saved) : DEFAULT_SOUNDS;
  });

  useEffect(() => {
    localStorage.setItem("soundConfig", JSON.stringify(soundConfig));
  }, [soundConfig]);

  const [blocklist, setBlocklist] = useState(() => {
    const saved = localStorage.getItem("blocklist");
    return saved ? JSON.parse(saved) : { words: "", users: "" };
  });

  // Saved here, enforced in main.cjs (which does the speaking).
  useEffect(() => {
    localStorage.setItem("blocklist", JSON.stringify(blocklist));
    window.electronAPI?.setBlocklist(blocklist);
  }, [blocklist]);

  const goHome = () => setPage("home");

  return (
    <main>
      <Home
        soundConfig={soundConfig}
        hidden={page !== "home"}
        onNavigate={setPage}
      />
      {page === "about" && <About onBack={goHome} />}
      {page === "settings" && (
        <Settings
          soundConfig={soundConfig}
          setSoundConfig={setSoundConfig}
          blocklist={blocklist}
          setBlocklist={setBlocklist}
          onBack={goHome}
        />
      )}
    </main>
  );
}
