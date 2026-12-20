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
# Thinking counts toward max_tokens on both models, so effort and max_tokens go together.
MODES = {
    "speedrun": {  # fast, simple hints
        "model": "claude-haiku-5-5",
        "effort": "low",
        "max_tokens": 700,
        "fallback": False,  # server-side fallback is not available for Haiku 5.5
    },
    "strategist": {  # deeper reasoning, slower and pricier
        "model": "claude-sonnet-5-5",
        "effort": "medium",
        "max_tokens": 3000,
        "fallback": True,
    },
}
DEFAULT_MODE = "speedrun"
FALLBACK_BETA = "server-side-fallback-2026-07-01"

SYSTEM_PROMPT = (
    "You help a player who is stuck in '{game}'. "
    "Always answer in English, briefly, with concrete numbered steps. "
    "If you are not sure about something specific to the game, say so instead of making it up. "
    "Use plain text, no Markdown."
)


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


def call_anthropic(api_key: str, game: str, question: str, mode: str = DEFAULT_MODE) -> dict:
    """Blocking HTTP call. Returns {"ok": bool, "text": str}.
    Does not depend on `decky`, so scripts/test_api.py can exercise it directly."""
    if not api_key:
        return {"ok": False, "text": "No API key saved. Add one first."}
    if not question.strip():
        return {"ok": False, "text": "Type a question."}

    cfg = MODES.get(mode, MODES[DEFAULT_MODE])
    payload = {
        "model": cfg["model"],
        "max_tokens": cfg["max_tokens"],
        "output_config": {"effort": cfg["effort"]},
        "system": SYSTEM_PROMPT.format(game=game or "an unknown game"),
        "messages": [{"role": "user", "content": question.strip()}],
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
    req = urllib.request.Request(
        API_URL, data=json.dumps(payload).encode("utf-8"), method="POST", headers=headers
    )

    timeout_msg = f"Request timed out ({TIMEOUT_S}s)."
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S, context=_ssl_context()) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        detail = _api_error_message(body)
        if e.code == 401:
            return {"ok": False, "text": "Invalid API key (401). Check that you copied all of it."}
        if e.code == 403:
            return {"ok": False, "text": f"The key lacks permission (403). {detail}"}
        if e.code == 404:
            return {"ok": False, "text": f"Model or endpoint not found (404). {detail}"}
        if e.code == 429:
            return {"ok": False, "text": f"Rate limit reached (429). Wait a moment. {detail}"}
        if e.code in (500, 502, 503, 529):
            return {"ok": False, "text": f"Anthropic is having issues ({e.code}). Try again. {detail}"}
        return {"ok": False, "text": f"HTTP error {e.code}: {detail}"}
    except urllib.error.URLError as e:
        reason = e.reason
        if isinstance(reason, (socket.timeout, TimeoutError)):
            return {"ok": False, "text": timeout_msg}
        if isinstance(reason, ssl.SSLError):
            return {"ok": False, "text": f"TLS certificate error: {reason}"}
        return {"ok": False, "text": f"No internet connection or DNS failure: {reason}"}
    except (socket.timeout, TimeoutError):
        return {"ok": False, "text": timeout_msg}
    except Exception as e:  # non-JSON response, etc.
        return {"ok": False, "text": f"Unexpected error: {type(e).__name__}: {e}"}

    stop = data.get("stop_reason")
    if stop == "refusal":
        return {"ok": False, "text": "The model declined to answer that question. Try rephrasing it."}

    # The response may include thinking/fallback blocks: only show text blocks.
    text = "\n".join(
        b.get("text", "") for b in data.get("content", []) if b.get("type") == "text"
    ).strip()
    if not text:
        return {"ok": False, "text": f"Empty response (stop_reason: {stop})."}
    if stop == "max_tokens":
        text += "\n\n(Answer cut off for length.)"
    return {"ok": True, "text": text}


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

    async def ask(self, game: str, question: str, mode: str = DEFAULT_MODE) -> dict:
        decky.logger.info(f"Question about '{game}' in {mode} mode ({len(question or '')} chars)")
        result = await asyncio.to_thread(
            call_anthropic, self._key(), game or "", question or "", mode
        )
        if result["ok"]:
            decky.logger.info("Answer received")
        else:
            decky.logger.warning(f"Ask failed: {result['text']}")
        return result

    async def _main(self):
        decky.logger.info("Pista loaded")

    async def _unload(self):
        decky.logger.info("Pista unloaded")

    async def _uninstall(self):
        pass
