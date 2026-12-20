ARG LIBRARY=docker.io/library
FROM ${LIBRARY}/eclipse-temurin:21-jdk-noble AS build
WORKDIR /src
COPY gradlew gradle.properties settings.gradle.kts build.gradle.kts ./
COPY gradle/ gradle/
COPY contract/ contract/
COPY shared/ shared/
COPY backend/ backend/
COPY ai/ ai/
RUN --mount=type=cache,id=day35-synapse-gradle,target=/root/.gradle ./gradlew --no-daemon :backend:bootJar

FROM ${LIBRARY}/eclipse-temurin:21-jre-noble
ARG BRAIN_VERSION=local
# Internal port used by the local Caddy and monitoring services.
ENV BRAIN_VERSION=$BRAIN_VERSION SERVER_PORT=8080
LABEL org.opencontainers.image.revision=$BRAIN_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 brain \
    && useradd --system --uid 10001 --gid 10001 --no-create-home brain
WORKDIR /app
COPY --from=build /src/backend/build/libs/second-brain.jar /app/second-brain.jar
# DJL extracts the native tokenizer on first use; this UID has no home directory.
ENV DJL_CACHE_DIR=/tmp/brain-djl
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-Djdk.httpclient.disableRetryConnect=true", "-Djdk.httpclient.enableAllMethodRetry=false", "-jar", "/app/second-brain.jar"]
