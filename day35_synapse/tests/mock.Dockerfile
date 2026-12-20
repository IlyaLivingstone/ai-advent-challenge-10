ARG LIBRARY=docker.io/library
FROM ${LIBRARY}/python:3.13-alpine
WORKDIR /qa
COPY --chmod=0644 monitoring_mock.py agent_fixture.py provider_probe.py reliability_mock.py ./
USER 10001:10001
CMD ["python", "-u", "reliability_mock.py"]
