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
  language: string;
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

// One-tap questions. They are sent in English; the backend asks the model to answer
// in the player's Steam language.
const QUICK_QUESTIONS = [
  { label: "⚔️ How do I beat this boss?", text: "How do I beat this boss?" },
  { label: "🗺️ How do I get past this area?", text: "How do I get past this area?" },
  { label: "🧭 What should I do next?", text: "What should I do next?" },
  { label: "🔍 What am I looking at?", text: "What is this, and how is it useful to me right now?" },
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
  const [language, setLanguage] = useState("english");

  // The component mounts when the panel opens: refresh the game in case it changed,
  // and keep checking for a fresh Steam + R1 screenshot while the panel is open.
  useEffect(() => {
    setGame(currentGame());
    getUseScreenshot().then(setUseShot).catch(() => {});
    SteamClient.Settings.GetCurrentLanguage()
      .then((l) => l && setLanguage(l))
      .catch(() => {});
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
          language,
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
    <PanelSection title="Ask">
      <PanelSectionRow>
        <div style={{ fontSize: "12px", opacity: 0.8, lineHeight: 1.5 }}>
          Game: <b>{game || "no game running"}</b>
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
          <div style={{ fontSize: "12px", opacity: 0.8 }}>{mode.busy}</div>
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

function Content() {
  const [settings, setSettings] = useState<Settings>({ modeIdx: 0, avoidSpoilers: true });

  // Restore the last mode and spoiler setting the player picked.
  useEffect(() => {
    Promise.all([getMode(), getAvoidSpoilers()]).then(([m, spoilers]) =>
      setSettings({
        modeIdx: Math.max(0, MODES.findIndex((x) => x.id === m)),
        avoidSpoilers: spoilers,
      }),
    );
  }, []);

  // Fast path first: questions on top, settings and the API key below.
  return (
    <>
      <AskSection settings={settings} />
      <SettingsSection settings={settings} onChange={setSettings} />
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
