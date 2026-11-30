package com.ilyalivingstone.aiadvent.day21.analysis;

/**
 * Ошибка analysis-компонентов (fixed chunking, metadata, validation, compare).
 *
 * <p>Код возврата повторяет контракт Python-пути: {@code 2} — конфиг/manifest/
 * пути, {@code 4} — некорректные данные (исходник, JSONL, чанк). Команды CLI
 * перекладывают его в {@link com.ilyalivingstone.aiadvent.day21.cli.CliException}.</p>
 */
public final class AnalysisException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final int exitCode;

    private AnalysisException(int exitCode, String message, Throwable cause) {
        super(message, cause);
        this.exitCode = exitCode;
    }

    public static AnalysisException config(String message) {
        return new AnalysisException(2, message, null);
    }

    public static AnalysisException config(String message, Throwable cause) {
        return new AnalysisException(2, message, cause);
    }

    public static AnalysisException data(String message) {
        return new AnalysisException(4, message, null);
    }

    public static AnalysisException data(String message, Throwable cause) {
        return new AnalysisException(4, message, cause);
    }

    public int exitCode() {
        return exitCode;
    }
}
