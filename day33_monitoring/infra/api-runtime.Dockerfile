# CI runtime image: consumes the bootJar built and tested once by the java job.
# The standard local build continues to use infra/api.Dockerfile.
FROM eclipse-temurin:21-jre-noble
ARG BRAIN_VERSION=local
# Keep the established container port, including on the pinned production bootstrap.
ENV BRAIN_VERSION=$BRAIN_VERSION SERVER_PORT=8080
LABEL org.opencontainers.image.revision=$BRAIN_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 brain \
    && useradd --system --uid 10001 --gid 10001 --no-create-home brain
WORKDIR /app
COPY --chmod=0644 infra/prebuilt/second-brain.jar /app/second-brain.jar
# DJL extracts the native tokenizer on first use; this UID has no home directory.
ENV DJL_CACHE_DIR=/tmp/brain-djl
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/second-brain.jar"]
