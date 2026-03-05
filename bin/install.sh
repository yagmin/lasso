#!/usr/bin/env bash
set -euo pipefail

# ── Resolve script location ─────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LASSO_CORE="$(cd "$SCRIPT_DIR/.." && pwd)"

# ── Parse flags ──────────────────────────────────────────────────────────
for arg in "$@"; do
  case "$arg" in
    --help|-h)
      echo "Usage: install.sh"
      echo "  Installs the lasso CLI globally via npm link. Run 'lasso init' in your project to set up Claude Code or Cursor integration."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg"
      echo "Usage: install.sh"
      exit 1
      ;;
  esac
done

# ── Check Node.js ────────────────────────────────────────────────────────
if ! command -v node &>/dev/null; then
  echo "Error: Node.js is not installed. Install Node.js >= 16.7.0 and try again."
  exit 1
fi

NODE_VERSION=$(node -v | sed 's/^v//')
NODE_MAJOR=$(echo "$NODE_VERSION" | cut -d. -f1)
NODE_MINOR=$(echo "$NODE_VERSION" | cut -d. -f2)

if [ "$NODE_MAJOR" -lt 16 ] || { [ "$NODE_MAJOR" -eq 16 ] && [ "$NODE_MINOR" -lt 7 ]; }; then
  echo "Error: Node.js >= 16.7.0 required (found v$NODE_VERSION)."
  exit 1
fi

echo "Node.js v$NODE_VERSION — OK"

# ── npm link ─────────────────────────────────────────────────────────────
echo "Linking lasso CLI..."
cd "$LASSO_CORE"
npm link

echo ""
if ! command -v lasso &>/dev/null; then
  echo "Warning: 'lasso' command not found on PATH after npm link."
  echo "Your npm global bin directory may not be on your PATH."
  echo "Check with: npm prefix -g"
  echo "Then add {prefix}/bin to your PATH."
  exit 1
fi

lasso --version
echo "CLI installed successfully."

# ── Next steps ───────────────────────────────────────────────────────────
echo ""
echo "Next steps:"
echo "  cd /your/project"
echo "  lasso init       # initialize .lasso/ directory"
echo "  lasso status     # check document counts"
echo "  lasso help       # see all commands"
