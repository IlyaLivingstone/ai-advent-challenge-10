FROM grafana/grafana:12.4.17
USER root
RUN mkdir -p /opt/day33/dashboards && chmod 0755 /opt/day33 /opt/day33/dashboards
COPY --chmod=0644 infra/grafana/provisioning/datasources/prometheus.yml /etc/grafana/provisioning/datasources/day33-prometheus.yml
COPY --chmod=0644 infra/grafana/provisioning/dashboards/day33.yml /etc/grafana/provisioning/dashboards/day33.yml
COPY --chmod=0644 infra/grafana/dashboards/second-brain.json /opt/day33/dashboards/second-brain.json
USER 472
