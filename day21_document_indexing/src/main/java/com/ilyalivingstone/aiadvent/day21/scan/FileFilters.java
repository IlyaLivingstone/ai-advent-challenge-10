package com.ilyalivingstone.aiadvent.day21.scan;

import java.nio.file.Path;
import java.util.Locale;
import java.util.Set;

/**
 * Единые правила исключений сканера. Правила применяются к пути относительно
 * корня единицы, поэтому одинаково работают для git-репозиториев, каталогов
 * вне git и docs-корней.
 *
 * <p>Обязательный минимум из контракта: {@code target/}, {@code node_modules/},
 * {@code .env*}, {@code rsa/}, {@code prod-keys-*}, {@code *.pem}, {@code *.ppk},
 * {@code *.key}. Дополнительно отсекаются прочие каталоги сборки и ключевые
 * расширения — чтобы секреты и артефакты не попадали в индекс.</p>
 */
public final class FileFilters {

    private static final Set<String> EXCLUDED_DIRS = Set.of(
            "target",
            "node_modules",
            ".git",
            ".idea",
            ".gradle",
            ".mvn",
            ".svelte-kit",
            ".next",
            ".nuxt",
            "build",
            "dist",
            "out",
            "coverage",
            ".cache",
            ".venv",
            "venv",
            "__pycache__",
            "rsa");

    private static final Set<String> EXCLUDED_DIR_PREFIXES = Set.of("prod-keys-");

    private static final Set<String> EXCLUDED_FILE_SUFFIXES = Set.of(
            ".pem", ".ppk", ".key", ".p12", ".pfx", ".jks", ".keystore",
            ".gpg", ".asc", ".crt", ".csr", ".der", ".kdbx", ".mobileprovision");

    private static final Set<String> EXCLUDED_FILE_NAMES = Set.of(
            ".ds_store", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
            ".netrc", ".npmrc", ".pgpass", "credentials.json", "secrets.yml");

    private FileFilters() {
    }

    /** Каталог отсекается целиком (не заходим внутрь). */
    public static boolean isExcludedDirectory(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (EXCLUDED_DIRS.contains(lower)) {
            return true;
        }
        for (String prefix : EXCLUDED_DIR_PREFIXES) {
            if (lower.startsWith(prefix)) {
                return true;
            }
        }
        return lower.startsWith(".env");
    }

    /** Файл не индексируется, даже если лежит в разрешённом каталоге. */
    public static boolean isExcludedFile(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.startsWith(".env")) {
            return true;
        }
        if (lower.startsWith("prod-keys-")) {
            return true;
        }
        if (EXCLUDED_FILE_NAMES.contains(lower)) {
            return true;
        }
        if (lower.startsWith("id_rsa") || lower.startsWith("id_dsa") || lower.startsWith("id_ed25519")) {
            return true;
        }
        for (String suffix : EXCLUDED_FILE_SUFFIXES) {
            if (lower.endsWith(suffix)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Проверка полного относительного пути: любой исключённый сегмент или
     * имя файла отсекает файл.
     */
    public static boolean isExcluded(Path relative) {
        if (relative == null || relative.getNameCount() == 0) {
            return true;
        }
        for (int i = 0; i < relative.getNameCount() - 1; i++) {
            if (isExcludedDirectory(relative.getName(i).toString())) {
                return true;
            }
        }
        return isExcludedFile(relative.getFileName().toString());
    }

    /** Документ, который индексируется как {@code type=doc}. */
    public static boolean isDocFile(Path relative, boolean allowRootReadme) {
        if (relative == null || relative.getNameCount() == 0) {
            return false;
        }
        if (isBpmnProcess(relative) || isDiagram(relative)) {
            return true;
        }
        String name = relative.getFileName().toString();
        String lower = name.toLowerCase(Locale.ROOT);
        if (name.equalsIgnoreCase("AGENTS.md")) {
            return true;
        }
        if (!lower.endsWith(".md")) {
            return false;
        }
        if (allowRootReadme && relative.getNameCount() == 1 && lower.equals("readme.md")) {
            return true;
        }
        for (int i = 0; i < relative.getNameCount() - 1; i++) {
            if (relative.getName(i).toString().equals("docs")) {
                return true;
            }
        }
        return false;
    }

    /**
     * BPMN процесса A3Lab: только {@code process/*.bpmn} внутри единицы.
     * Тестовые схемы ({@code src/test/resources/...}) и {@code target/} отсекаются:
     * это фикстуры раннера, а не описание рабочего процесса.
     */
    public static boolean isBpmnProcess(Path relative) {
        if (relative == null || relative.getNameCount() == 0) {
            return false;
        }
        String name = relative.getFileName().toString().toLowerCase(Locale.ROOT);
        if (!name.endsWith(".bpmn")) {
            return false;
        }
        boolean inProcessDir = false;
        for (int i = 0; i < relative.getNameCount() - 1; i++) {
            String segment = relative.getName(i).toString().toLowerCase(Locale.ROOT);
            if (segment.equals("process")) {
                inProcessDir = true;
            }
            if (segment.equals("test") || segment.equals("tests") || segment.equals("it")) {
                return false;
            }
        }
        return inProcessDir;
    }

    /**
     * Диаграмма PlantUML/Mermaid под {@code docs/}: текст схемы — такое же
     * evidence, как Markdown. Корневой {@code uml.puml} вне docs не берём.
     */
    public static boolean isDiagram(Path relative) {
        if (relative == null || relative.getNameCount() == 0) {
            return false;
        }
        String name = relative.getFileName().toString().toLowerCase(Locale.ROOT);
        if (!name.endsWith(".puml") && !name.endsWith(".mmd")) {
            return false;
        }
        for (int i = 0; i < relative.getNameCount() - 1; i++) {
            if (relative.getName(i).toString().equals("docs")) {
                return true;
            }
        }
        return false;
    }
}
