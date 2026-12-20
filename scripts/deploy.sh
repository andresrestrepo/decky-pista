#!/usr/bin/env bash
# Builds the plugin, installs it into the local Decky Loader and restarts the service.
# Run it from a regular terminal on the Deck, not the integrated terminal of the
# VS Code Flatpak (no sudo or systemctl there). Asks for the sudo password.
set -euo pipefail

NAME="decky-pista"   # folder name = name of the settings/logs folders
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGINS_DIR="$HOME/homebrew/plugins"
DEST="$PLUGINS_DIR/$NAME"

cd "$ROOT"

# pnpm lives inside the nvm Node version.
if ! command -v pnpm >/dev/null 2>&1; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22.16.0 >/dev/null
fi
command -v pnpm >/dev/null || { echo "pnpm not found (nvm use 22.16.0)"; exit 1; }

echo "==> Building"
[ -d node_modules ] || pnpm i --frozen-lockfile
pnpm run build

# Layout documented by the template (README > Distribution):
#   dist/index.js, package.json, plugin.json, main.py, LICENSE
for f in dist/index.js main.py plugin.json package.json LICENSE; do
  [ -f "$f" ] || { echo "Missing $f"; exit 1; }
done
[ -d "$PLUGINS_DIR" ] || { echo "$PLUGINS_DIR does not exist: is Decky Loader installed?"; exit 1; }

echo "==> Installing to $DEST (sudo)"
sudo rm -rf -- "$DEST"
sudo mkdir -p -- "$DEST/dist"
sudo cp dist/index.js "$DEST/dist/"
sudo cp main.py plugin.json package.json LICENSE README.md "$DEST/"

echo "==> Restarting plugin_loader"
sudo systemctl restart plugin_loader

echo "Done. Installed files:"
find "$DEST" -type f | sed "s|$DEST/|  |"
echo "Plugin logs: $HOME/homebrew/logs/$NAME/"
