import asyncio
import json
import os
import socket
import ssl
import urllib.error
import urllib.request

# Decky injects this module at runtime (see decky.pyi).
import decky

API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2023-06-01"
TIMEOUT_S = 90

# Gamer-flavored "modes": each maps to a model and its request settings.
# Thinking (and the search-filtering code the web tool writes) counts toward max_tokens,
# so effort and max_tokens go together.
MODES = {
    "speedrun": {  # fast, simple hints
        "model": "claude-haiku-5-5",
        "effort": "low",
        "max_tokens": 2000,
        "fallback": False,  # server-side fallback is not available for Haiku 5.5
    },
    "strategist": {  # deeper reasoning, slower and pricier
        "model": "claude-sonnet-5-5",
        "effort": "medium",
        "max_tokens": 4000,
        "fallback": True,
    },
}
DEFAULT_MODE = "speedrun"
FALLBACK_BETA = "server-side-fallback-2026-07-01"

# Server-side web search: Anthropic runs the searches, no client code needed.
# max_uses caps searches per question (each search is billed on top of tokens).
WEB_SEARCH_TOOL = {"type": "web_search_20260318", "name": "web_search", "max_uses": 3}
# The server-side search loop can pause a long turn (stop_reason "pause_turn"); we resume it.
MAX_RESUMES = 3

SYSTEM_PROMPT = (
    "You help a player who is stuck in '{game}'. "
    "Answer in the same language the player writes in, and keep it brief. "
    "You can search the web. Search when the answer depends on specifics of this game "
    "(locations, items, bosses, quests, puzzles) that you are not sure about, and prefer "
    "the game's wikis and well-known guides. Don't search for things you already know well. "
    "If you still aren't sure after searching, say so instead of making it up. "
    "Use plain text, no Markdown.\n\n"
    "{style}"
)

# The two answer styles, toggled by the "Avoid spoilers" switch in the UI.
STYLE_SPOILER_FREE = (
    "Spoiler-free mode is on: act as a guide, not a walkthrough. "
    "Help the player find the answer on their own instead of handing it over: "
    "give a nudge, the next small step, what to pay attention to, or a leading question. "
    "Do not reveal the full solution, exact item locations, puzzle answers or complete boss "
    "strategies, and do not mention story events, characters or areas the player has not "
    "brought up, even if your search results contain them. If they ask outright for the "
    "full solution, give one more hint and remind them they can turn off 'Avoid spoilers' to get it."
)
STYLE_DIRECT = "Give the direct solution as concrete numbered steps."


class ApiError(Exception):
    """A failure with a message that is ready to show to the player."""


def _ssl_context() -> ssl.SSLContext:
    """Robust TLS context: Decky's bundled Python may not see the system
    certificates, so try certifi first and then the SteamOS CA bundle."""
    try:
        import certifi  # bundled in the Decky v4 binary (not verified as a public API)
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        pass
    for path in ("/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/cert.pem"):
        if os.path.exists(path):
            return ssl.create_default_context(cafile=path)
    return ssl.create_default_context()


def _api_error_message(body: str) -> str:
    try:
        err = json.loads(body).get("error", {})
        return f"{err.get('type', 'error')}: {err.get('message', body)}"
    except Exception:
        return body[:500]


def _post(payload: dict, headers: dict) -> dict:
    """One POST to the Messages API. Raises ApiError with a readable message."""
    req = urllib.request.Request(
        API_URL, data=json.dumps(payload).encode("utf-8"), method="POST", headers=headers
    )
    timeout_msg = f"Request timed out ({TIMEOUT_S}s)."
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=_ssl_context()) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        detail = _api_error_message(body)
        if e.code == 401:
            raise ApiError("Invalid API key (401). Check that you copied all of it.")
        if e.code == 403:
            raise ApiError(f"The key lacks permission (403). {detail}")
        if e.code == 404:
            raise ApiError(f"Model or endpoint not found (404). {detail}")
        if e.code == 429:
            raise ApiError(f"Rate limit reached (429). Wait a moment. {detail}")
        if e.code in (500, 502, 503, 529):
            raise ApiError(f"Anthropic is having issues ({e.code}). Try again. {detail}")
        raise ApiError(f"HTTP error {e.code}: {detail}")
    except urllib.error.URLError as e:
        reason = e.reason
        if isinstance(reason, (socket.timeout, TimeoutError)):
            raise ApiError(timeout_msg)
        if isinstance(reason, ssl.SSLError):
            raise ApiError(f"TLS certificate error: {reason}")
        raise ApiError(f"No internet connection or DNS failure: {reason}")
    except (socket.timeout, TimeoutError):
        raise ApiError(timeout_msg)
    except Exception as e:  # non-JSON response, etc.
        raise ApiError(f"Unexpected error: {type(e).__name__}: {e}")


def _answer_text(content: list) -> str:
    """Text of the final answer. With web search, the model may write a short preamble
    before searching, and citations split the answer into several text blocks: keep only
    the text after the last tool block and join it without separators."""
    last_tool = -1
    for i, b in enumerate(content):
        t = b.get("type", "")
        if t == "server_tool_use" or t.endswith("_tool_result"):
            last_tool = i
    return "".join(
        b.get("text", "") for b in content[last_tool + 1 :] if b.get("type") == "text"
    ).strip()


def call_anthropic(
    api_key: str, game: str, question: str, mode: str = DEFAULT_MODE, avoid_spoilers: bool = True
) -> dict:
    """Blocking HTTP call. Returns {"ok": bool, "text": str, "searches": int}.
    Does not depend on `decky`, so scripts/test_api.py can exercise it directly."""
    if not api_key:
        return {"ok": False, "text": "No API key saved. Add one first.", "searches": 0}
    if not question.strip():
        return {"ok": False, "text": "Type a question.", "searches": 0}

    cfg = MODES.get(mode, MODES[DEFAULT_MODE])
    messages = [{"role": "user", "content": question.strip()}]
    payload = {
        "model": cfg["model"],
        "max_tokens": cfg["max_tokens"],
        "output_config": {"effort": cfg["effort"]},
        "system": SYSTEM_PROMPT.format(
            game=game or "an unknown game",
            style=STYLE_SPOILER_FREE if avoid_spoilers else STYLE_DIRECT,
        ),
        "tools": [WEB_SEARCH_TOOL],
        "messages": messages,
    }
    headers = {
        "x-api-key": api_key,
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
    }
    if cfg["fallback"]:
        # If a safety classifier declines, the API retries on a fallback model in the same call.
        payload["fallbacks"] = "default"
        headers["anthropic-beta"] = FALLBACK_BETA

    searches = 0
    try:
        data = _post(payload, headers)
        for _ in range(MAX_RESUMES + 1):
            usage = (data.get("usage") or {}).get("server_tool_use") or {}
            searches += usage.get("web_search_requests", 0) or 0
            if data.get("stop_reason") != "pause_turn":
                break
            # Resume: send the paused response back unchanged, no extra user message.
            messages.append({"role": "assistant", "content": data.get("content", [])})
            container = (data.get("container") or {}).get("id")
            if container:  # web search filtering runs in a container; keep using the same one
                payload["container"] = container
            data = _post(payload, headers)
    except ApiError as e:
        return {"ok": False, "text": str(e), "searches": searches}

    stop = data.get("stop_reason")
    if stop == "pause_turn":
        return {"ok": False, "text": "The search took too long. Try again.", "searches": searches}
    if stop == "refusal":
        return {
            "ok": False,
            "text": "The model declined to answer that question. Try rephrasing it.",
            "searches": searches,
        }

    # The response may also include thinking/fallback/search blocks: only show the answer text.
    text = _answer_text(data.get("content", []))
    if not text:
        return {"ok": False, "text": f"Empty response (stop_reason: {stop}).", "searches": searches}
    if stop == "max_tokens":
        text += "\n\n(Answer cut off for length.)"
    return {"ok": True, "text": text, "searches": searches}


class Plugin:
    def _cfg_path(self) -> str:
        return os.path.join(decky.DECKY_PLUGIN_SETTINGS_DIR, "cfg.json")

    def _load(self) -> dict:
        try:
            with open(self._cfg_path(), "r", encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return {}
        except Exception as e:
            decky.logger.error(f"Could not read cfg.json: {e}")
            return {}

    def _save(self, cfg: dict) -> None:
        os.makedirs(decky.DECKY_PLUGIN_SETTINGS_DIR, exist_ok=True)
        path = self._cfg_path()
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cfg, f)
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)

    def _key(self) -> str:
        return self._load().get("api_key", "")

    async def has_key(self) -> bool:
        return bool(self._key())

    async def set_key(self, key: str) -> bool:
        key = (key or "").strip()
        if not key:
            return False
        cfg = self._load()
        cfg["api_key"] = key
        self._save(cfg)
        decky.logger.info("API key saved")
        return True

    async def key_hint(self) -> str:
        key = self._key()
        return key[-4:] if len(key) >= 4 else ""

    async def get_mode(self) -> str:
        mode = self._load().get("mode", DEFAULT_MODE)
        return mode if mode in MODES else DEFAULT_MODE

    async def set_mode(self, mode: str) -> bool:
        if mode not in MODES:
            return False
        cfg = self._load()
        cfg["mode"] = mode
        self._save(cfg)
        decky.logger.info(f"Mode set to {mode}")
        return True

    async def get_avoid_spoilers(self) -> bool:
        return bool(self._load().get("avoid_spoilers", True))

    async def set_avoid_spoilers(self, value: bool) -> bool:
        cfg = self._load()
        cfg["avoid_spoilers"] = bool(value)
        self._save(cfg)
        decky.logger.info(f"Avoid spoilers set to {bool(value)}")
        return True

    async def ask(
        self, game: str, question: str, mode: str = DEFAULT_MODE, avoid_spoilers: bool = True
    ) -> dict:
        decky.logger.info(
            f"Question about '{game}' in {mode} mode, avoid_spoilers={avoid_spoilers} "
            f"({len(question or '')} chars)"
        )
        result = await asyncio.to_thread(
            call_anthropic, self._key(), game or "", question or "", mode, bool(avoid_spoilers)
        )
        if result["ok"]:
            decky.logger.info(f"Answer received ({result['searches']} web searches)")
        else:
            decky.logger.warning(f"Ask failed: {result['text']}")
        return result

    async def _main(self):
        decky.logger.info("Pista loaded")

    async def _unload(self):
        decky.logger.info("Pista unloaded")

    async def _uninstall(self):
        pass
