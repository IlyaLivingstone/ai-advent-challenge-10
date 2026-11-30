package com.ilyalivingstone.aiadvent.day21.corpus;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.util.DefaultIndenter;
import com.fasterxml.jackson.core.util.DefaultPrettyPrinter;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.PropertyNamingStrategies;
import com.ilyalivingstone.aiadvent.day21.model.CorpusManifest;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Детерминированная запись/чтение {@code manifest.json}: no timestamps,
 * относительные пути, фиксированный порядок полей и map-ключей.
 */
public final class ManifestWriter {

    public static final String GENERATOR = "java:CorpusIngestor";

    private static final ObjectMapper MAPPER = new ObjectMapper()
            .setPropertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE)
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);

    private ManifestWriter() {
    }

    public static String toJson(CorpusManifest manifest) {
        DefaultPrettyPrinter printer = new DefaultPrettyPrinter();
        DefaultIndenter indenter = new DefaultIndenter("  ", "\n");
        printer.indentObjectsWith(indenter);
        printer.indentArraysWith(indenter);
        try {
            return MAPPER.writer(printer).writeValueAsString(manifest) + "\n";
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("cannot serialize manifest", e);
        }
    }

    public static void write(Path path, CorpusManifest manifest) throws IOException {
        Path parent = path.toAbsolutePath().getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Files.writeString(path, toJson(manifest), StandardCharsets.UTF_8);
    }

    public static CorpusManifest read(Path path) throws IOException {
        return MAPPER.readValue(Files.readString(path, StandardCharsets.UTF_8), CorpusManifest.class);
    }
}
