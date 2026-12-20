import {
  ButtonItem,
  Focusable,
  PanelSection,
  PanelSectionRow,
  Router,
  SliderField,
  TextField,
  ToggleField,
  staticClasses,
} from "@decky/ui";
import { callable, definePlugin } from "@decky/api";
import { useEffect, useState } from "react";
import { FaLightbulb } from "react-icons/fa";

type AskResult = { ok: boolean; text: string; searches?: number };
type AskOptions = {
  mode: Mode;
  avoid_spoilers: boolean;
  use_screenshot: boolean;
  preset: boolean;
};
type ScreenshotStatus = { found: boolean; age_s: number };

const hasKey = callable<[], boolean>("has_key");
const setKey = callable<[key: string], boolean>("set_key");
const keyHint = callable<[], string>("key_hint");
const ask = callable<[game: string, question: string, options: AskOptions], AskResult>("ask");
const screenshotStatus = callable<[], ScreenshotStatus>("screenshot_status");
const getUseScreenshot = callable<[], boolean>("get_use_screenshot");
const setUseScreenshotBackend = callable<[value: boolean], boolean>("set_use_screenshot");
const getMode = callable<[], Mode>("get_mode");
const setModeBackend = callable<[mode: Mode], boolean>("set_mode");
const getAvoidSpoilers = callable<[], boolean>("get_avoid_spoilers");
const setAvoidSpoilersBackend = callable<[value: boolean], boolean>("set_avoid_spoilers");

// Order matters: the slider index maps to this list (easy -> hard, like a difficulty pick).
const MODES = [
  { id: "speedrun", label: "⚡ Speedrun", hint: "Haiku · quick, simple hints", busy: "Speedrunning…" },
  { id: "strategist", label: "🧠 Strategist", hint: "Sonnet · deeper reasoning, slower", busy: "Plotting a strategy…" },
] as const;
type Mode = (typeof MODES)[number]["id"];

// One-tap questions. They are in English, so the answer comes back in English.
// `label` is the button; `text` is what the model gets, spelled out so it never has to
// guess what "this" means.
const QUICK_QUESTIONS = [
  {
    label: "⚔️ How do I beat this boss?",
    text: "I'm fighting the boss or enemy in my screenshot. How do I beat it?",
  },
  {
    label: "🗺️ How do I get past this area?",
    text: "I'm stuck in the area in my screenshot. How do I get past it, or where should I go?",
  },
  {
    label: "🧭 What should I do next?",
    text: "Based on where I am in my screenshot, what should I do next?",
  },
];

const SCREENSHOT_POLL_MS = 5000;

const currentGame = () => Router.MainRunningApp?.display_name ?? "";

const formatAge = (s: number) => (s < 60 ? "just now" : `${Math.round(s / 60)} min ago`);

function KeySection() {
  const [stored, setStored] = useState<boolean | null>(null);
  const [hint, setHint] = useState("");
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);

  const refresh = async () => {
    const has = await hasKey();
    setStored(has);
    setHint(has ? await keyHint() : "");
  };

  useEffect(() => {
    refresh();
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      if (await setKey(input)) {
        setInput("");
        setEditing(false);
        await refresh();
      }
    } finally {
      setSaving(false);
    }
  };

  if (stored === null) {
    return (
      <PanelSection title="API key">
        <PanelSectionRow>Loading…</PanelSectionRow>
      </PanelSection>
    );
  }

  if (stored && !editing) {
    return (
      <PanelSection title="API key">
        <PanelSectionRow>
          <ButtonItem layout="below" label={`••••${hint}`} onClick={() => setEditing(true)}>
            Edit
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    );
  }

  return (
    <PanelSection title="API key">
      <PanelSectionRow>
        <TextField
          label="Anthropic API key"
          bIsPassword
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={saving || !input.trim()} onClick={save}>
          {saving ? "Saving…" : "Save"}
        </ButtonItem>
      </PanelSectionRow>
      {stored && (
        <PanelSectionRow>
          <ButtonItem
            layout="below"
            onClick={() => {
              setInput("");
              setEditing(false);
            }}
          >
            Cancel
          </ButtonItem>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}

// Chat-style "typing" bubble shown while waiting: the answer arrives all at once
// (no streaming), so this is the only sign that something is happening.
const TYPING_CSS = `
@keyframes pista-dot {
  0%, 60%, 100% { transform: translateY(0); opacity: 0.35; }
  30% { transform: translateY(-5px); opacity: 1; }
}
.pista-typing {
  display: inline-flex; align-items: center; gap: 10px;
  padding: 10px 14px; border-radius: 16px 16px 16px 4px;
  background: rgba(255, 255, 255, 0.08);
}
.pista-dots { display: inline-flex; gap: 5px; }
.pista-dots span {
  width: 8px; height: 8px; border-radius: 50%; background: currentColor;
  animation: pista-dot 1.2s infinite ease-in-out;
}
.pista-dots span:nth-child(2) { animation-delay: 0.15s; }
.pista-dots span:nth-child(3) { animation-delay: 0.3s; }
`;

function TypingIndicator({ label }: { label: string }) {
  return (
    <div className="pista-typing" role="status" aria-label={label}>
      <style>{TYPING_CSS}</style>
      <div className="pista-dots">
        <span />
        <span />
        <span />
      </div>
      <span style={{ fontSize: "13px", opacity: 0.85 }}>{label}</span>
    </div>
  );
}

type Settings = { modeIdx: number; avoidSpoilers: boolean };

function AskSection({ settings }: { settings: Settings }) {
  const mode = MODES[settings.modeIdx];
  const [game, setGame] = useState(currentGame);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<AskResult | null>(null);
  const [shot, setShot] = useState<ScreenshotStatus>({ found: false, age_s: 0 });
  // The player's choice; it only applies when a recent screenshot exists.
  const [useShot, setUseShot] = useState(true);
  const attachShot = shot.found && useShot;

  // The component mounts when the panel opens: refresh the game in case it changed,
  // and keep checking for a fresh Steam + R1 screenshot while the panel is open.
  useEffect(() => {
    setGame(currentGame());
    getUseScreenshot().then(setUseShot).catch(() => {});
    const poll = () => screenshotStatus().then(setShot).catch(() => {});
    poll();
    const id = setInterval(poll, SCREENSHOT_POLL_MS);
    return () => clearInterval(id);
  }, []);

  const send = async (text: string, preset: boolean) => {
    const g = currentGame();
    setGame(g);
    setLoading(true);
    setAnswer(null);
    try {
      setAnswer(
        await ask(g, text, {
          mode: mode.id,
          avoid_spoilers: settings.avoidSpoilers,
          use_screenshot: attachShot,
          preset,
        }),
      );
    } catch (e) {
      setAnswer({ ok: false, text: `Error calling the backend: ${e}` });
    } finally {
      setLoading(false);
    }
  };

  // One focusable block per paragraph, so the D-pad steps through the answer
  // and the Quick Access Menu scrolls to the focused paragraph.
  const paragraphs = answer ? answer.text.split(/\n\s*\n/).filter((p) => p.trim()) : [];

  return (
    <PanelSection>
      <PanelSectionRow>
        {/* The game is the first thing the player sees: big and bold, or muted if none. */}
        <div
          style={{
            fontSize: game ? "20px" : "15px",
            fontWeight: game ? 700 : 400,
            opacity: game ? 1 : 0.6,
            lineHeight: 1.25,
            padding: "4px 0 6px",
            wordBreak: "break-word",
          }}
        >
          {game || "No game running"}
        </div>
      </PanelSectionRow>
      <PanelSectionRow>
        <ToggleField
          label="📸 Include screenshot"
          description={
            shot.found
              ? `Screenshot from ${formatAge(shot.age_s)}. Take a newer one any time with STEAM + R1.`
              : "Take one in game with STEAM + R1, then come back here (last 10 min)."
          }
          checked={attachShot}
          disabled={!shot.found}
          onChange={(v) => {
            setUseShot(v);
            setUseScreenshotBackend(v);
          }}
        />
      </PanelSectionRow>
      {QUICK_QUESTIONS.map((q) => (
        <PanelSectionRow key={q.text}>
          <ButtonItem layout="below" disabled={loading} onClick={() => send(q.text, true)}>
            {q.label}
          </ButtonItem>
        </PanelSectionRow>
      ))}
      <PanelSectionRow>
        <TextField
          label="Or ask your own question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={loading || !question.trim()} onClick={() => send(question, false)}>
          Ask
        </ButtonItem>
      </PanelSectionRow>
      {loading && (
        <PanelSectionRow>
          <TypingIndicator label={mode.busy} />
        </PanelSectionRow>
      )}
      {answer && (
        <PanelSectionRow>
          <Focusable flow-children="down" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {paragraphs.map((p, i) => (
              <Focusable
                key={i}
                onActivate={() => {}}
                style={{
                  whiteSpace: "pre-wrap",
                  fontSize: "13px",
                  lineHeight: 1.4,
                  color: answer.ok ? undefined : "#ff8080",
                  padding: "2px 4px",
                }}
              >
                {p}
              </Focusable>
            ))}
            {answer.ok && !!answer.searches && (
              <div style={{ fontSize: "11px", opacity: 0.6 }}>🔎 {answer.searches} web searches</div>
            )}
          </Focusable>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}

function SettingsSection({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const mode = MODES[settings.modeIdx];
  return (
    <PanelSection title="Settings">
      <PanelSectionRow>
        <SliderField
          label="Mode"
          description={mode.hint}
          value={settings.modeIdx}
          min={0}
          max={MODES.length - 1}
          step={1}
          notchCount={MODES.length}
          notchLabels={MODES.map((m, i) => ({ notchIndex: i, label: m.label, value: i }))}
          notchTicksVisible
          onChange={(i) => {
            onChange({ ...settings, modeIdx: i });
            setModeBackend(MODES[i].id);
          }}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ToggleField
          label="Avoid spoilers"
          description={settings.avoidSpoilers ? "Hints that guide you, no full solution" : "Straight to the solution"}
          checked={settings.avoidSpoilers}
          onChange={(v) => {
            onChange({ ...settings, avoidSpoilers: v });
            setAvoidSpoilersBackend(v);
          }}
        />
      </PanelSectionRow>
    </PanelSection>
  );
}

const DEFAULT_SETTINGS: Settings = { modeIdx: 0, avoidSpoilers: true };

function Content() {
  // null until the saved settings load: Steam's SliderField doesn't follow a `value` that
  // changes right after it mounts, so the Settings section waits for the real values.
  const [settings, setSettings] = useState<Settings | null>(null);

  // Restore the last mode and spoiler setting the player picked.
  useEffect(() => {
    Promise.all([getMode(), getAvoidSpoilers()])
      .then(([m, spoilers]) =>
        setSettings({
          modeIdx: Math.max(0, MODES.findIndex((x) => x.id === m)),
          avoidSpoilers: spoilers,
        }),
      )
      .catch(() => setSettings(DEFAULT_SETTINGS));
  }, []);

  // Fast path first: questions on top, settings and the API key below.
  return (
    <>
      <AskSection settings={settings ?? DEFAULT_SETTINGS} />
      {settings && <SettingsSection settings={settings} onChange={setSettings} />}
      <KeySection />
    </>
  );
}

export default definePlugin(() => ({
  name: "Pista",
  titleView: <div className={staticClasses.Title}>Pista</div>,
  content: <Content />,
  icon: <FaLightbulb />,
}));
