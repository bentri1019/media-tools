FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3-venv \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir 'yt-dlp[default]' \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY cloud/ ./cloud/
COPY web/style.css ./web/style.css
ENV PATH="/opt/yt-dlp/bin:${PATH}" PORT=10000 MEDIA_BIND=0.0.0.0
USER node
EXPOSE 10000
CMD ["node", "cloud/server.mjs"]
