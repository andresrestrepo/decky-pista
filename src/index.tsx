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

type AskResult = { ok: boolean; text: string };

const hasKey = callable<[], boolean>("has_key");
const setKey = callable<[key: string], boolean>("set_key");
const keyHint = callable<[], string>("key_hint");
const ask = callable<
  [game: string, question: string, mode: Mode, avoidSpoilers: boolean],
  AskResult
>("ask");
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

const currentGame = () => Router.MainRunningApp?.display_name ?? "";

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

function AskSection() {
  const [game, setGame] = useState(currentGame);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<AskResult | null>(null);
  const [modeIdx, setModeIdx] = useState(0);
  const mode = MODES[modeIdx];
  const [avoidSpoilers, setAvoidSpoilers] = useState(true);

  // The component mounts when the panel opens: refresh the game in case it changed,
  // and restore the last mode and spoiler setting the player picked.
  useEffect(() => {
    setGame(currentGame());
    getMode().then((m) => setModeIdx(Math.max(0, MODES.findIndex((x) => x.id === m))));
    getAvoidSpoilers().then(setAvoidSpoilers);
  }, []);

  const onModeChange = (i: number) => {
    setModeIdx(i);
    setModeBackend(MODES[i].id);
  };

  const onAsk = async () => {
    const g = currentGame();
    setGame(g);
    setLoading(true);
    setAnswer(null);
    try {
      setAnswer(await ask(g, question, mode.id, avoidSpoilers));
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
        <div style={{ fontSize: "12px", opacity: 0.8 }}>
          Game: <b>{game || "no game running"}</b>
        </div>
      </PanelSectionRow>
      <PanelSectionRow>
        <SliderField
          label="Mode"
          description={mode.hint}
          value={modeIdx}
          min={0}
          max={MODES.length - 1}
          step={1}
          notchCount={MODES.length}
          notchLabels={MODES.map((m, i) => ({ notchIndex: i, label: m.label, value: i }))}
          notchTicksVisible
          disabled={loading}
          onChange={onModeChange}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ToggleField
          label="Avoid spoilers"
          description={avoidSpoilers ? "Hints that guide you, no full solution" : "Straight to the solution"}
          checked={avoidSpoilers}
          disabled={loading}
          onChange={(v) => {
            setAvoidSpoilers(v);
            setAvoidSpoilersBackend(v);
          }}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <TextField
          label="What are you stuck on?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <ButtonItem layout="below" disabled={loading || !question.trim()} onClick={onAsk}>
          {loading ? mode.busy : "Ask"}
        </ButtonItem>
      </PanelSectionRow>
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
          </Focusable>
        </PanelSectionRow>
      )}
    </PanelSection>
  );
}

function Content() {
  return (
    <>
      <KeySection />
      <AskSection />
    </>
  );
}

export default definePlugin(() => ({
  name: "Pista",
  titleView: <div className={staticClasses.Title}>Pista</div>,
  content: <Content />,
  icon: <FaLightbulb />,
}));
