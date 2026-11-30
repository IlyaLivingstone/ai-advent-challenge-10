package com.ilyalivingstone.aiadvent.day21.corpus;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

/**
 * Read-only чтение git-метаданных источника: ветка/commit не создаются и не
 * меняются. Для обычного каталога возвращает {@code null}/false.
 */
public final class GitProbe {

    private static final long TIMEOUT_SECONDS = 30;

    private GitProbe() {
    }

    /** Описание источника для manifest: commit SHA только если он реально есть. */
    public record SourceInfo(String repo, String kind, String commitSha, boolean dirty) {
    }

    public static SourceInfo describe(String repo, Path root, String kind) {
        if (!"git".equals(kind)) {
            return new SourceInfo(repo, kind, null, false);
        }
        String commit = git(root, "rev-parse", "HEAD").orElse(null);
        boolean dirty = git(root, "status", "--porcelain", "-uno")
                .map(output -> !output.isBlank())
                .orElse(false);
        return new SourceInfo(repo, kind, commit, dirty);
    }

    private static Optional<String> git(Path root, String... args) {
        List<String> command = new java.util.ArrayList<>();
        command.add("git");
        command.add("-c");
        command.add("core.quotepath=false");
        command.add("-C");
        command.add(root.toString());
        command.addAll(List.of(args));
        ProcessBuilder builder = new ProcessBuilder(command);
        builder.redirectError(ProcessBuilder.Redirect.DISCARD);
        try {
            Process process = builder.start();
            StringBuilder output = new StringBuilder();
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
                char[] buffer = new char[8192];
                int read;
                while ((read = reader.read(buffer)) >= 0) {
                    output.append(buffer, 0, read);
                }
            }
            if (!process.waitFor(TIMEOUT_SECONDS, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                return Optional.empty();
            }
            if (process.exitValue() != 0) {
                return Optional.empty();
            }
            String value = output.toString().strip();
            return value.isEmpty() ? Optional.empty() : Optional.of(value);
        } catch (IOException e) {
            return Optional.empty();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Optional.empty();
        }
    }
}
