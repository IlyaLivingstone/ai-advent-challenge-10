FROM prom/prometheus:v3.13.7
COPY --chmod=0644 infra/prometheus/prometheus.yml /etc/prometheus/prometheus.yml
