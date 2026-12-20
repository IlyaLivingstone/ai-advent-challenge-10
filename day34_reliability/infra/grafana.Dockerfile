FROM grafana/grafana:12.4.17
USER root
RUN mkdir -p /opt/day34/dashboards && chmod 0755 /opt/day34 /opt/day34/dashboards
COPY --chmod=0644 infra/grafana/provisioning/datasources/prometheus.yml /etc/grafana/provisioning/datasources/day34-prometheus.yml
COPY --chmod=0644 infra/grafana/provisioning/dashboards/day34.yml /etc/grafana/provisioning/dashboards/day34.yml
COPY --chmod=0644 infra/grafana/dashboards/second-brain.json /opt/day34/dashboards/second-brain.json
USER 472
