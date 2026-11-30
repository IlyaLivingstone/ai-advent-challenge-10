package com.ilyalivingstone.aiadvent.day21.corpus;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.CorpusPaths;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.DocumentConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.GeneratedReadmeConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.NormalizationConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.PageEquivalentConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.PdfConfig;
import com.ilyalivingstone.aiadvent.day21.corpus.CorpusConfig.SourceConfig;
import com.ilyalivingstone.aiadvent.day21.io.PathSafety;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Загрузка и строгая валидация {@code config/corpus.json}. Схема совместима
 * с текущим Python-конфигом, поэтому Java ingest читает тот же файл.
 */
public final class CorpusConfigLoader {

    public static final int SCHEMA_VERSION = 1;
    public static final Set<String> SOURCE_TYPES = Set.of("readme", "article", "pdf", "code");
    public static final Set<String> FORMATS = Set.of("markdown", "java", "bpmn", "pdf");
    public static final Set<String> PROFILES = Set.of("verbatim", "prose");

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Pattern REPO_NAME = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]*$");
    private static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern HTTP = Pattern.compile("^https?://");

    private CorpusConfigLoader() {
    }

    public static CorpusConfig load(Path path) {
        String raw;
        try {
            raw = Files.readString(path, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new CorpusConfigException("cannot read config " + path + ": " + e.getMessage(), e);
        }
        JsonNode root;
        try {
            root = MAPPER.readTree(raw);
        } catch (IOException e) {
            throw new CorpusConfigException("config " + path + " is not valid JSON: " + e.getMessage(), e);
        }
        return fromJson(root);
    }

    public static CorpusConfig fromJson(JsonNode root) {
        requireObject(root, "config");
        int schema = requireInt(root, "schema_version", "config");
        if (schema != SCHEMA_VERSION) {
            throw new CorpusConfigException("config: unsupported schema_version " + schema
                    + ", expected " + SCHEMA_VERSION);
        }

        JsonNode corpusNode = requireObjectField(root, "corpus", "config");
        String corpusRoot = safe(requireText(corpusNode, "root", "config.corpus"), "config.corpus.root");
        String unit = safe(requireText(corpusNode, "unit", "config.corpus"), "config.corpus.unit");
        if (unit.split("/").length < 2) {
            throw new CorpusConfigException("config.corpus.unit must look like 'rc-robot/<unit>'");
        }
        String rawName = requireText(corpusNode, "raw", "config.corpus");
        if (rawName.contains("/") || rawName.equals(".") || rawName.equals("..")) {
            throw new CorpusConfigException("config.corpus.raw must be a single directory name");
        }
        boolean gitMarker = optionalBool(corpusNode, "git_marker", true, "config.corpus.git_marker");
        CorpusPaths paths = new CorpusPaths(corpusRoot, unit, rawName, gitMarker);

        Map<String, SourceConfig> sources = parseSources(root);
        PageEquivalentConfig page = parsePageEquivalent(root);
        NormalizationConfig normalization = parseNormalization(root);
        List<String> excludes = parseStringList(root, "exclude_patterns", "config.exclude_patterns", List.of());
        List<DocumentConfig> documents = parseDocuments(root, sources);
        List<PdfConfig> pdfs = parsePdfs(root, documents);
        GeneratedReadmeConfig readme = parseReadme(root);
        if (readme.enabled()) {
            boolean duplicate = documents.stream().anyMatch(document -> document.dest().equals(readme.dest()))
                    || pdfs.stream().anyMatch(pdf -> pdf.dest().equals(readme.dest()));
            if (duplicate) {
                throw new CorpusConfigException("config.generated_readme.dest duplicates " + readme.dest());
            }
        }
        List<String> requireTypes = parseStringList(root, "require_source_types", "config.require_source_types",
                List.of());
        for (String sourceType : requireTypes) {
            if (!SOURCE_TYPES.contains(sourceType)) {
                throw new CorpusConfigException("config.require_source_types must be a subset of " + SOURCE_TYPES);
            }
        }
        return new CorpusConfig(schema, paths, sources, page, normalization, List.copyOf(excludes),
                List.copyOf(documents), List.copyOf(pdfs), readme, List.copyOf(requireTypes));
    }

    private static Map<String, SourceConfig> parseSources(JsonNode root) {
        JsonNode sourcesNode = requireObjectField(root, "sources", "config");
        if (sourcesNode.isEmpty()) {
            throw new CorpusConfigException("config.sources must be a non-empty object");
        }
        Map<String, SourceConfig> sources = new LinkedHashMap<>();
        var fields = sourcesNode.fields();
        while (fields.hasNext()) {
            Map.Entry<String, JsonNode> entry = fields.next();
            String name = entry.getKey();
            JsonNode node = entry.getValue();
            String label = "config.sources." + name;
            requireObject(node, label);
            String kind = optionalText(node, "kind", label);
            if (kind == null) {
                kind = "plain-directory";
            }
            if (!kind.equals("git") && !kind.equals("plain-directory")) {
                throw new CorpusConfigException(label + ".kind must be 'git' or 'plain-directory'");
            }
            String repo = requireText(node, "repo", label);
            if (!REPO_NAME.matcher(repo).matches()) {
                throw new CorpusConfigException(label + ".repo must match " + REPO_NAME.pattern());
            }
            String env = optionalText(node, "env", label);
            String defaultValue = optionalText(node, "default", label);
            String derive = optionalText(node, "derive", label);
            if (derive != null && !derive.equals("transport_parent")) {
                throw new CorpusConfigException(label + ".derive supports only 'transport_parent'");
            }
            sources.put(name, new SourceConfig(name, kind, repo, env, defaultValue, derive));
        }
        if (!sources.containsKey("transport")) {
            throw new CorpusConfigException("config.sources must declare the primary 'transport' source");
        }
        return sources;
    }

    private static PageEquivalentConfig parsePageEquivalent(JsonNode root) {
        JsonNode node = root.path("page_equivalent");
        if (node.isMissingNode() || node.isNull()) {
            throw new CorpusConfigException("config: missing required key 'page_equivalent'");
        }
        requireObject(node, "config.page_equivalent");
        int charsPerPage = optionalInt(node, "chars_per_page", 1800, "config.page_equivalent.chars_per_page");
        if (charsPerPage <= 0) {
            throw new CorpusConfigException("config.page_equivalent.chars_per_page must be a positive integer");
        }
        String counting = optionalText(node, "counting", "config.page_equivalent");
        if (counting == null) {
            counting = "normalized_chars_without_page_markers";
        }
        if (!counting.equals("normalized_chars_without_page_markers")) {
            throw new CorpusConfigException("config.page_equivalent.counting supports only "
                    + "'normalized_chars_without_page_markers'");
        }
        int targetMin = optionalInt(node, "target_min", 30, "config.page_equivalent.target_min");
        if (targetMin < 0) {
            throw new CorpusConfigException("config.page_equivalent.target_min must be a non-negative integer");
        }
        List<Integer> range = new ArrayList<>();
        JsonNode rangeNode = node.path("target_range");
        if (rangeNode.isMissingNode() || rangeNode.isNull()) {
            range.add(targetMin);
            range.add(targetMin);
        } else if (rangeNode.isArray() && rangeNode.size() == 2
                && rangeNode.get(0).isInt() && rangeNode.get(1).isInt()) {
            range.add(rangeNode.get(0).asInt());
            range.add(rangeNode.get(1).asInt());
            if (range.get(0) > range.get(1)) {
                throw new CorpusConfigException("config.page_equivalent.target_range must be [low, high]");
            }
        } else {
            throw new CorpusConfigException("config.page_equivalent.target_range must be [low, high] integers");
        }
        boolean enforceMin = optionalBool(node, "enforce_min", true, "config.page_equivalent.enforce_min");
        return new PageEquivalentConfig(charsPerPage, counting, targetMin, List.copyOf(range), enforceMin);
    }

    private static NormalizationConfig parseNormalization(JsonNode root) {
        JsonNode node = root.path("normalization");
        if (node.isMissingNode() || node.isNull()) {
            return NormalizationConfig.defaults();
        }
        requireObject(node, "config.normalization");
        String unicode = optionalText(node, "unicode_form", "config.normalization");
        if (unicode == null) {
            unicode = "NFC";
        }
        if (!unicode.equals("NFC")) {
            throw new CorpusConfigException("config.normalization.unicode_form supports only 'NFC'");
        }
        String newline = optionalText(node, "newline", "config.normalization");
        if (newline == null) {
            newline = "LF";
        }
        if (!newline.equals("LF")) {
            throw new CorpusConfigException("config.normalization.newline supports only 'LF'");
        }
        boolean strip = optionalBool(node, "strip_trailing_whitespace", true,
                "config.normalization.strip_trailing_whitespace");
        int maxBlank = optionalInt(node, "max_blank_lines", 1, "config.normalization.max_blank_lines");
        if (maxBlank < 0) {
            throw new CorpusConfigException("config.normalization.max_blank_lines must be a non-negative integer");
        }
        return new NormalizationConfig(unicode, newline, strip, maxBlank);
    }

    private static List<DocumentConfig> parseDocuments(JsonNode root, Map<String, SourceConfig> sources) {
        JsonNode documentsNode = root.path("documents");
        if (!documentsNode.isArray() || documentsNode.isEmpty()) {
            throw new CorpusConfigException("config.documents must be a non-empty list");
        }
        Set<String> seenSources = new HashSet<>();
        Set<String> seenDest = new HashSet<>();
        List<DocumentConfig> documents = new ArrayList<>();
        int index = 0;
        for (JsonNode node : documentsNode) {
            String label = "config.documents[" + index + "]";
            requireObject(node, label);
            String source = requireText(node, "source", label);
            if (!sources.containsKey(source)) {
                throw new CorpusConfigException(label + ".source " + source + " is not declared in config.sources");
            }
            String path = safe(requireText(node, "path", label), label + ".path");
            String dest = safe(requireText(node, "dest", label), label + ".dest");
            if (!seenSources.add(source + "\u0000" + path)) {
                throw new CorpusConfigException(label + ": duplicate source file " + path);
            }
            if (!seenDest.add(dest)) {
                throw new CorpusConfigException(label + ": duplicate dest " + dest);
            }
            String sourceType = requireText(node, "source_type", label);
            if (!SOURCE_TYPES.contains(sourceType)) {
                throw new CorpusConfigException(label + ".source_type must be one of " + SOURCE_TYPES);
            }
            String format = requireText(node, "format", label);
            if (!FORMATS.contains(format)) {
                throw new CorpusConfigException(label + ".format must be one of " + FORMATS);
            }
            String profile = optionalText(node, "profile", label);
            if (profile == null) {
                profile = "verbatim";
            }
            if (!PROFILES.contains(profile)) {
                throw new CorpusConfigException(label + ".profile must be one of " + PROFILES);
            }
            String title = requireText(node, "title", label);
            documents.add(new DocumentConfig(source, path, dest, sourceType, format, profile, title));
            index++;
        }
        return documents;
    }

    private static List<PdfConfig> parsePdfs(JsonNode root, List<DocumentConfig> documents) {
        JsonNode pdfsNode = root.path("pdfs");
        if (pdfsNode.isMissingNode() || pdfsNode.isNull()) {
            return List.of();
        }
        if (!pdfsNode.isArray()) {
            throw new CorpusConfigException("config.pdfs must be a list");
        }
        Set<String> seenDest = new HashSet<>();
        for (DocumentConfig document : documents) {
            seenDest.add(document.dest());
        }
        List<PdfConfig> pdfs = new ArrayList<>();
        int index = 0;
        for (JsonNode node : pdfsNode) {
            String label = "config.pdfs[" + index + "]";
            requireObject(node, label);
            String dest = safe(requireText(node, "dest", label), label + ".dest");
            String raw = safe(requireText(node, "raw", label), label + ".raw");
            if (!seenDest.add(dest)) {
                throw new CorpusConfigException(label + ": duplicate dest " + dest);
            }
            if (!"pdf".equals(requireText(node, "source_type", label))
                    || !"pdf".equals(requireText(node, "format", label))) {
                throw new CorpusConfigException(label + ": source_type and format must be 'pdf'");
            }
            for (String key : List.of("title", "origin_url", "license", "retrieved_at")) {
                String value = requireText(node, key, label);
                if (value.isBlank()) {
                    throw new CorpusConfigException(label + "." + key + " must be a non-empty string");
                }
            }
            String file = optionalText(node, "file", label);
            String downloadUrl = optionalText(node, "download_url", label);
            if ((file == null) == (downloadUrl == null)) {
                throw new CorpusConfigException(label + ": exactly one of 'file' or 'download_url' is required");
            }
            String originUrl = requireText(node, "origin_url", label);
            if (!HTTP.matcher(originUrl).find()) {
                throw new CorpusConfigException(label + ".origin_url must be an http(s) URL");
            }
            if (downloadUrl != null && !HTTP.matcher(downloadUrl).find()) {
                throw new CorpusConfigException(label + ".download_url must be an http(s) URL");
            }
            String sha256 = optionalText(node, "sha256_raw", label);
            if (sha256 != null && !SHA256.matcher(sha256).matches()) {
                throw new CorpusConfigException(label + ".sha256_raw must be a hex SHA-256");
            }
            Long bytesRaw = optionalLong(node, "bytes_raw", label);
            if (bytesRaw != null && bytesRaw <= 0) {
                throw new CorpusConfigException(label + ".bytes_raw must be a positive integer");
            }
            pdfs.add(new PdfConfig(dest, raw, "pdf", "pdf", file, downloadUrl,
                    requireText(node, "title", label), originUrl, requireText(node, "license", label),
                    optionalText(node, "doi", label), requireText(node, "retrieved_at", label),
                    sha256, bytesRaw));
            index++;
        }
        return pdfs;
    }

    private static GeneratedReadmeConfig parseReadme(JsonNode root) {
        JsonNode node = root.path("generated_readme");
        if (node.isMissingNode() || node.isNull()) {
            return new GeneratedReadmeConfig(false, null, "readme", "Day 21 corpus");
        }
        requireObject(node, "config.generated_readme");
        boolean enabled = optionalBool(node, "enabled", false, "config.generated_readme.enabled");
        if (!enabled) {
            return new GeneratedReadmeConfig(false, null, "readme", "Day 21 corpus");
        }
        String dest = safe(requireText(node, "dest", "config.generated_readme"), "config.generated_readme.dest");
        String sourceType = optionalText(node, "source_type", "config.generated_readme");
        if (sourceType == null) {
            sourceType = "readme";
        }
        if (!sourceType.equals("readme")) {
            throw new CorpusConfigException("config.generated_readme.source_type must be 'readme'");
        }
        String title = optionalText(node, "title", "config.generated_readme");
        if (title == null || title.isBlank()) {
            title = "Day 21 corpus";
        }
        return new GeneratedReadmeConfig(true, dest, sourceType, title);
    }

    private static List<String> parseStringList(JsonNode root, String field, String label,
                                                List<String> defaultValue) {
        JsonNode node = root.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return defaultValue;
        }
        if (!node.isArray()) {
            throw new CorpusConfigException(label + " must be a list of non-empty strings");
        }
        List<String> result = new ArrayList<>();
        for (JsonNode item : node) {
            if (!item.isTextual() || item.asText().isBlank()) {
                throw new CorpusConfigException(label + " must be a list of non-empty strings");
            }
            result.add(item.asText());
        }
        return result;
    }

    private static String safe(String value, String label) {
        try {
            return PathSafety.requireRelativePosix(value, label);
        } catch (IllegalArgumentException e) {
            throw new CorpusConfigException(e.getMessage());
        }
    }

    private static void requireObject(JsonNode node, String label) {
        if (node == null || !node.isObject()) {
            throw new CorpusConfigException(label + " must be an object");
        }
    }

    private static JsonNode requireObjectField(JsonNode parent, String field, String label) {
        JsonNode node = parent.path(field);
        if (node.isMissingNode() || node.isNull()) {
            throw new CorpusConfigException(label + ": missing required key '" + field + "'");
        }
        requireObject(node, label + "." + field);
        return node;
    }

    private static String requireText(JsonNode parent, String field, String label) {
        JsonNode node = parent.path(field);
        if (!node.isTextual() || node.asText().isBlank()) {
            throw new CorpusConfigException(label + "." + field + " must be a non-empty string");
        }
        return node.asText();
    }

    private static String optionalText(JsonNode parent, String field, String label) {
        JsonNode node = parent.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return null;
        }
        if (!node.isTextual()) {
            throw new CorpusConfigException(label + "." + field + " must be a string or null");
        }
        return node.asText();
    }

    private static int requireInt(JsonNode parent, String field, String label) {
        JsonNode node = parent.path(field);
        if (!node.isInt()) {
            throw new CorpusConfigException(label + "." + field + " must be an integer");
        }
        return node.asInt();
    }

    private static int optionalInt(JsonNode parent, String field, int defaultValue, String label) {
        JsonNode node = parent.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return defaultValue;
        }
        if (!node.isInt()) {
            throw new CorpusConfigException(label + " must be an integer");
        }
        return node.asInt();
    }

    private static Long optionalLong(JsonNode parent, String field, String label) {
        JsonNode node = parent.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return null;
        }
        if (!node.isIntegralNumber()) {
            throw new CorpusConfigException(label + "." + field + " must be an integer");
        }
        return node.asLong();
    }

    private static boolean optionalBool(JsonNode parent, String field, boolean defaultValue, String label) {
        JsonNode node = parent.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return defaultValue;
        }
        if (!node.isBoolean()) {
            throw new CorpusConfigException(label + " must be a boolean");
        }
        return node.asBoolean();
    }
}
