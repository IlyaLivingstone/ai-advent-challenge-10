FROM eclipse-temurin:21-jdk-noble AS build
WORKDIR /src
COPY baseline/day33-api-source.tar.gz baseline/SHA256SUMS /tmp/day33/
RUN (cd /tmp/day33 && sha256sum -c SHA256SUMS) \
    && tar -xzf /tmp/day33/day33-api-source.tar.gz \
    && ./gradlew --no-daemon :backend:bootJar

FROM eclipse-temurin:21-jre-noble
ARG BRAIN_VERSION=day33-frozen
ENV BRAIN_VERSION=$BRAIN_VERSION SERVER_PORT=8080 DJL_CACHE_DIR=/tmp/brain-djl
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 brain \
    && useradd --system --uid 10001 --gid 10001 --no-create-home brain
WORKDIR /app
COPY --from=build /src/backend/build/libs/second-brain.jar /app/second-brain.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/second-brain.jar"]
