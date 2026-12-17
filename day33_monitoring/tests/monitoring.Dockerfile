FROM python:3.13-alpine
WORKDIR /qa
COPY --chmod=0644 monitoring_mock.py monitoring_check.py acceptance.py agent_acceptance.py agent_fixture.py provider_probe.py ./
USER 10001:10001
CMD ["python", "-u", "monitoring_mock.py"]
