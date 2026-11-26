package com.ilyalivingstone.aiadvent.day19.composition;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Отдельный каталог файлов, которые создаёт MCP-инструмент {@code saveToFile}.
 *
 * <p>Запись атомарная: содержимое пишется во временный файл рядом с целевым и
 * затем перемещается через {@link StandardCopyOption#ATOMIC_MOVE}. Имена
 * ограничены безопасным шаблоном, пути с разделителями и {@code ..}
 * отклоняются, поэтому инструмент не может выйти за пределы каталога.</p>
 */
@Component
public class CompositionFileStore {

    private static final Logger log = LoggerFactory.getLogger(CompositionFileStore.class);
    private static final Pattern NAME_PATTERN = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,119}");

    private final JsonMapper jsonMapper;
    private final Path directory;

    public CompositionFileStore(
            JsonMapper jsonMapper,
            @Value("${app.composition.files-dir:data/composition/files}") String directory) {
        this.jsonMapper = jsonMapper;
        this.directory = Path.of(directory).toAbsolutePath().normalize();
    }

    public Map<String, Object> save(String filename, String content, String format) {
        if (content == null || content.isBlank()) {
            throw new CompositionToolException("saveToFile требует непустой content");
        }
        String normalizedFormat = normalizeFormat(format, filename);
        String normalizedName = normalizeName(filename, normalizedFormat);
        String stored = "json".equals(normalizedFormat) ? normalizeJson(content) : content;
        try {
            Files.createDirectories(directory);
            Path target = resolveSafe(normalizedName);
            boolean overwritten = Files.exists(target);
            Path temp = directory.resolve(normalizedName + "."
                    + java.util.UUID.randomUUID() + ".tmp");
            Files.writeString(temp, stored, StandardCharsets.UTF_8);
            try {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException atomicFailure) {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
            }
            byte[] bytes = Files.readAllBytes(target);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("filename", normalizedName);
            result.put("path", target.toString());
            result.put("directory", directory.toString());
            result.put("format", normalizedFormat);
            result.put("bytes", bytes.length);
            result.put("sha256", sha256(bytes));
            result.put("writtenAt", Instant.now().toString());
            result.put("atomic", true);
            result.put("overwritten", overwritten);
            result.put("contentPreview", stored.length() > 320 ? stored.substring(0, 320) + "…" : stored);
            log.info("saveToFile записал {} байт в {}", bytes.length, target);
            return result;
        } catch (IOException error) {
            throw new CompositionToolException("Не удалось записать файл " + normalizedName
                    + ": " + error.getMessage(), error);
        }
    }

    public List<Map<String, Object>> list() {
        if (!Files.isDirectory(directory)) {
            return List.of();
        }
        try (var stream = Files.list(directory)) {
            List<Map<String, Object>> files = new ArrayList<>();
            stream.filter(Files::isRegularFile)
                    .filter(path -> !path.getFileName().toString().endsWith(".tmp"))
                    .sorted(Comparator.comparingLong((Path path) -> path.toFile().lastModified()).reversed())
                    .forEach(path -> {
                        try {
                            byte[] bytes = Files.readAllBytes(path);
                            Map<String, Object> view = new LinkedHashMap<>();
                            view.put("filename", path.getFileName().toString());
                            view.put("bytes", bytes.length);
                            view.put("modifiedAt", Instant.ofEpochMilli(path.toFile().lastModified()).toString());
                            view.put("sha256", sha256(bytes));
                            view.put("downloadUrl", "/api/composition/files/"
                                    + java.net.URLEncoder.encode(path.getFileName().toString(),
                                    StandardCharsets.UTF_8));
                            files.add(view);
                        } catch (IOException ignored) {
                            // файл исчез между list и read — не показываем
                        }
                    });
            return files;
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось получить список файлов " + directory, error);
        }
    }

    public String read(String filename) {
        Path path = resolveSafe(normalizeExistingName(filename));
        if (!Files.isRegularFile(path)) {
            throw new PipelineNotFoundException("Файл не найден: " + filename);
        }
        try {
            return Files.readString(path, StandardCharsets.UTF_8);
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось прочитать файл " + filename, error);
        }
    }

    public boolean exists(String filename) {
        try {
            return Files.isRegularFile(resolveSafe(normalizeExistingName(filename)));
        } catch (RuntimeException error) {
            return false;
        }
    }

    public int count() {
        return list().size();
    }

    public String directoryPath() {
        return directory.toString();
    }

    public Path directory() {
        return directory;
    }

    private Path resolveSafe(String filename) {
        Path target = directory.resolve(filename).normalize();
        if (!target.startsWith(directory)) {
            throw new CompositionToolException("Недопустимое имя файла: " + filename);
        }
        return target;
    }

    private static String normalizeName(String filename, String format) {
        String name = filename == null || filename.isBlank()
                ? "pipeline-result-" + Instant.now().toEpochMilli()
                : filename.strip();
        if (!name.contains(".")) {
            name = name + ("json".equals(format) ? ".json" : ".txt");
        }
        if (!NAME_PATTERN.matcher(name).matches() || name.contains("..")) {
            throw new CompositionToolException(
                    "filename должен соответствовать [A-Za-z0-9][A-Za-z0-9._-]{0,119}: " + filename);
        }
        return name;
    }

    private static String normalizeExistingName(String filename) {
        String name = filename == null ? "" : filename.strip();
        if (!NAME_PATTERN.matcher(name).matches() || name.contains("..")) {
            throw new CompositionToolException("Недопустимое имя файла: " + filename);
        }
        return name;
    }

    private static String normalizeFormat(String format, String filename) {
        String value = format == null ? "" : format.strip().toLowerCase(Locale.ROOT);
        if (value.isEmpty()) {
            value = filename != null && filename.toLowerCase(Locale.ROOT).endsWith(".txt")
                    ? "text" : "json";
        }
        if (!"json".equals(value) && !"text".equals(value)) {
            throw new CompositionToolException("format должен быть json или text, получено: " + format);
        }
        return value;
    }

    private String normalizeJson(String content) {
        try {
            JsonNode node = jsonMapper.readTree(content);
            return jsonMapper.writeValueAsString(node);
        } catch (RuntimeException error) {
            Map<String, Object> wrapped = new LinkedHashMap<>();
            wrapped.put("format", "text");
            wrapped.put("content", content);
            return jsonMapper.writeValueAsString(wrapped);
        }
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException error) {
            return "";
        }
    }
}
