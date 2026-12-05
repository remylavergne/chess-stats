#!/usr/bin/env bash
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
cd "$SCRIPT_DIR/.."   # scripts/ is inside the repo root — one level up
set -e

# one-click install for non-technical users
# This script installs everything needed to run chess-stats locally

echo "=== chess-stats one-click installation ==="
echo ""

# Detect OS
OS=$(uname -s)
case "$OS" in
    Darwin*)
        # macOS
        echo "Installing on macOS..."
        echo "Prerequisites for macOS:"
        echo "  - Python ≥ 3.12 (via Homebrew)"
        echo "  - Node 22 (via Homebrew)"
        echo "  - Stockfish (via Homebrew)"
        echo ""
        
        # Install prerequisites if missing
        if command -v brew >/dev/null 2>&1; then
            echo "Installing Python via Homebrew..."
            brew install python@3.12 || echo "Python already installed or brew error"
            
            echo "Installing Node via Homebrew..."
            brew install node || echo "Node already installed or brew error"
            
            echo "Installing Stockfish via Homebrew..."
            brew install stockfish || echo "Stockfish already installed or brew error"
        else
            echo "Warning: Homebrew not found. Install it manually or use a package manager."
            echo "After installing prerequisites, rerun this script."
            exit 1
        fi
        ;;
    
    Linux*)
        # Linux
        echo "Installing on Linux..."
        echo "Prerequisites for Linux:"
        echo "  - Python ≥ 3.12 (via apt)"
        echo "  - Node (via apt)"
        echo "  - Stockfish (via apt)"
        echo ""
        
        # Install prerequisites if missing
        if command -v apt-get >/dev/null 2>&1; then
            echo "Installing Python via apt..."
            sudo apt-get update && sudo apt-get install -y python3 python3-pip || echo "Python already installed or apt error"

            echo "Installing Node via apt..."
            sudo apt-get install -y nodejs npm || echo "Node already installed or apt error"

            echo "Installing Stockfish via apt..."
            sudo apt-get install -y stockfish || echo "Stockfish already installed or apt error"
            # Debian installs it outside PATH (/usr/games) — make it findable
            export PATH="/usr/games:$PATH"
            if [ -x /usr/games/stockfish ]; then export CHESSSTATS_STOCKFISH=/usr/games/stockfish; fi
        else
            echo "Warning: apt-get not found. Install prerequisites manually."
            exit 1
        fi
        ;;
    
    *)
        echo "Unknown OS: $OS"
        echo "This script only supports macOS and Linux."
        echo "For Windows, use scripts/one-click-install.ps1"
        exit 1
        ;;
esac

# Verify prerequisites
echo ""
echo "Verifying prerequisites..."
command -v python3 >/dev/null && python3 --version || echo "Python not installed"
command -v node >/dev/null && node --version || echo "Node not installed"
command -v stockfish >/dev/null && echo "Stockfish found: $(command -v stockfish)" || echo "Stockfish not in PATH"

# Install uv for Python virtual environment
echo ""
echo "Installing uv (Python package manager)..."
curl -L https://astral.sh/uv/install.sh | sh || { echo "uv install failed"; exit 1; }
export PATH="$HOME/.local/bin:$PATH"

# Create Python virtual environment and install deps
echo ""
echo "Creating Python virtual environment..."
uv venv --python 3.12 .venv || { echo "uv venv failed"; exit 1; }

echo "Installing Python dependencies..."
uv pip install --python .venv -e ".[api,dev]" || { echo "uv pip install failed"; exit 1; }

# Build frontend SPA
echo ""
echo "Installing frontend dependencies..."
cd web; npm install || { echo "npm install failed"; exit 1; }

echo "Building frontend SPA..."
npm run build || { echo "npm build failed"; exit 1; }

# Disable coach features (no LLM endpoint)
cd ..
echo ""
echo "Setting coach to disabled mode..."
echo "Coach features require an LLM endpoint. By default, embeddings are off."
echo "To enable coach later, set the LLM URL in Settings."

# Run the app (embeddings off unless the user runs llama-server / Ollama)
echo ""
echo "Starting chess-stats app..."
mkdir -p var
CHESSSTATS_EMBED_URL="" PYTHONPATH=src .venv/bin/python -m chessstats.api --db var/chessstats.db --port 8000 --host 127.0.0.1 &
wait $(jobs -p)
