# one-click install for Windows users
# One-click install for Windows (non-technical users)
# This script installs everything needed to run chess-stats locally
# Run from repo root: cd /path/to/chess-stats && scripts/one-click-install.ps1
# This script installs everything needed to run chess-stats locally

Write-Host "=== chess-stats one-click installation ==="
Write-Host ""

# Check OS (Windows only)
Write-Host "Installing on Windows..."
Write-Host ""

# Prerequisites explanation
Write-Host "Prerequisites for Windows:"
Write-Host "  - Python ≥ 3.12"
Write-Host "  - Node 22"
Write-Host "  - Stockfish"
Write-Host ""

# Install Python via winget or manual download
if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Installing Python via winget..."
    winget install Python.Python.3.12
    Write-Host "Python installation complete."
} else {
    Write-Host "Warning: winget not found. Install Python manually:"
    Write-Host "  - Download Python 3.12+ from python.org"
    Write-Host "  - Install the MSI installer"
    Write-Host "  - Verify python --version works"
}

# Install Node via winget or manual download
if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Installing Node via winget..."
    winget install NodeJS.NodeJS.LTS
    Write-Host "Node installation complete."
} else {
    Write-Host "Warning: winget not found. Install Node manually:"
    Write-Host "  - Download Node.js from nodejs.org"
    Write-Host "  - Install the MSI installer"
    Write-Host "  - Verify node --version works"
}

# Install Stockfish (Windows path is non-trivial)
Write-Host "Installing Stockfish..."
Write-Host "Stockfish binary path on Windows is non-trivial."
Write-Host "Options:"
Write-Host "  - Download Stockfish binary from stockfish.online"
Write-Host "  - Install via winget if available"
Write-Host ""

if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "Installing Stockfish via winget..."
    winget install stockfish
    Write-Host "Stockfish installation complete."
} else {
    Write-Host "Warning: winget not found. Install Stockfish manually:"
    Write-Host "  - Download Stockfish binary from stockfish.online"
    Write-Host "  - Place in PATH or set CHESSSTATS_STOCKFISH environment variable"
    Write-Host "  - Windows path: verify 'stockfish' command works"
}
$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")

# Verify prerequisites
Write-Host ""
Write-Host "Verifying prerequisites..."
python --version
node --version
stockfish --version

# Install uv (Python package manager)
Write-Host ""
Write-Host "Installing uv..."
# Install uv via PowerShell script from astral.sh
irm https://astral.sh/uv/install.ps1 | iex
$env:Path += ";$env:USERPROFILE\.local\bin"

# Create Python virtual environment and install deps
Write-Host ""
Write-Host "Creating Python virtual environment..."
uv venv .venv
if ($LASTEXITCODE -ne 0) { Write-Host "uv venv failed"; exit 1 }

Write-Host "Installing Python dependencies..."
uv pip install --python .venv -e ".[api,dev]"
if ($LASTEXITCODE -ne 0) { Write-Host "uv pip install failed"; exit 1 }

# Build frontend SPA
Write-Host ""
Write-Host "Installing frontend dependencies..."
cd web
npm install
if ($LASTEXITCODE -ne 0) { Write-Host "npm install failed"; exit 1 }
npm run build
if ($LASTEXITCODE -ne 0) { Write-Host "npm build failed"; exit 1 }

# Disable coach (no LLM endpoint)
Write-Host ""
Write-Host "Coach features disabled by default."
Write-Host "To enable coach later, set LLM URL in Settings."

cd ..
# Run the app
Write-Host ""
Write-Host "Starting chess-stats app..."
$env:PYTHONPATH = "src"
$env:CHESSSTATS_EMBED_URL = ""
$process = Start-Process -NoNewWindow -PassThru `
  -FilePath ".\.venv\Scripts\python.exe" `
  -ArgumentList "-m chessstats.api --db var/chessstats.db --port 8000 --host 127.0.0.1"

Write-Host ""
Write-Host "=== Installation complete ==="
Write-Host "The app is now running on http://localhost:8000"
Write-Host ""
Write-Host "To use:"
Write-Host "  1. Open http://localhost:8000 in your browser"
Write-Host "  2. Enter your chess.com username"
Write-Host "  3. Full archive fetched and engine-analyzed"
Write-Host ""
Write-Host "Coach disabled by default (no LLM endpoint)"

# Wait for process
Wait-Process -Id $process.Id