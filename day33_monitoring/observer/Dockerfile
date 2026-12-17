FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /state && chown 10001:10001 /state
COPY --chmod=0644 config.py clients.py report.py main.py ./
USER 10001:10001
CMD ["python", "main.py"]
