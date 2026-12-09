FROM ghcr.io/linuxserver/orcaslicer:latest

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg python3 python3-pip xvfb \
    && if curl -fsSL https://files.openscad.org/OBS-Repository-Key.pub \
          | gpg --dearmor -o /usr/share/keyrings/openscad.gpg \
        && echo "deb [signed-by=/usr/share/keyrings/openscad.gpg] https://download.opensuse.org/repositories/home:/t-paul/Debian_13/ ./" \
          > /etc/apt/sources.list.d/openscad-nightly.list \
        && apt-get update \
        && apt-get install -y --no-install-recommends openscad-nightly; then \
        ln -sf /usr/bin/openscad-nightly /usr/local/bin/openscad; \
    else \
        rm -f /etc/apt/sources.list.d/openscad-nightly.list \
        && apt-get update \
        && apt-get install -y --no-install-recommends openscad; \
    fi \
    && pip3 install --no-cache-dir --break-system-packages fastapi uvicorn python-multipart requests pywebpush \
    && rm -rf /var/lib/apt/lists/*

ENV LANG=C.UTF-8 LC_ALL=C.UTF-8

WORKDIR /app
COPY locales ./locales
COPY src ./src

ENTRYPOINT ["uvicorn", "--app-dir", "/app/src", "orclipper.main:app", "--host", "0.0.0.0", "--port", "8000"]
