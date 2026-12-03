# chess-stats: SPA + API + Stockfish in one image.
# NOTE: runtime deps duplicate pyproject's [api] list because the app is run
# from source (PYTHONPATH=/app/src) — design/schema.sql and data/openings.tsv
# are resolved as Path(__file__).parents[2], so the src/ tree layout is load-
# bearing; a pip-install of the package would break those anchors.
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM python:3.12-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends stockfish \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN pip install --no-cache-dir "fastapi>=0.115" "uvicorn>=0.30" "python-chess>=1.11" "httpx>=0.29" "numpy>=2.5" "scikit-learn>=1.9"
COPY src ./src
COPY design ./design
COPY data ./data
COPY --from=web /web/dist ./web/dist
ENV PYTHONPATH=/app/src \
    CHESSSTATS_STOCKFISH=/usr/games/stockfish
EXPOSE 8000
CMD ["python", "-m", "chessstats.api", "--db", "var/chessstats.db", "--host", "0.0.0.0"]
