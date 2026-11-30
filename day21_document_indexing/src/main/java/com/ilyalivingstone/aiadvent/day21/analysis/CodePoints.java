package com.ilyalivingstone.aiadvent.day21.analysis;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Unicode-помощники analysis-слоя.
 *
 * <p>Контракт дня 21 (как в Python-реализации):</p>
 * <ul>
 *   <li>{@code startChar}/{@code endChar} — смещения в Unicode code points;</li>
 *   <li>поле {@code chars} — длина в UTF-16 code units (в Java это
 *       {@link String#length()});</li>
 *   <li>текст корпуса — UTF-8 без BOM, LF, без одиночных суррогатов.</li>
 * </ul>
 */
public final class CodePoints {

    private CodePoints() {
    }

    public static int length(String text) {
        return text.codePointCount(0, text.length());
    }

    public static int utf16Units(String text) {
        return text.length();
    }

    /** UTF-16 index for a code-point offset. */
    public static int utf16Index(String text, int codePointOffset) {
        if (codePointOffset < 0 || codePointOffset > length(text)) {
            throw new IllegalArgumentException(
                    "code-point offset " + codePointOffset + " is outside [0, " + length(text) + "]");
        }
        return text.offsetByCodePoints(0, codePointOffset);
    }

    /** Code-point offset for a UTF-16 index. */
    public static int utf16IndexToCodePoint(String text, int utf16Index) {
        if (utf16Index < 0 || utf16Index > text.length()) {
            throw new IllegalArgumentException(
                    "UTF-16 index " + utf16Index + " is outside [0, " + text.length() + "]");
        }
        return text.codePointCount(0, utf16Index);
    }

    /** Точный срез по code-point offsets. */
    public static String substring(String text, int start, int end) {
        if (start < 0 || end < start || end > length(text)) {
            throw new IllegalArgumentException(
                    "bad code-point slice [" + start + ", " + end + ") for a text of length " + length(text));
        }
        return text.substring(utf16Index(text, start), utf16Index(text, end));
    }

    /** 1-based номер строки, содержащей code-point offset. */
    public static int lineNumber(String text, int codePointOffset) {
        if (codePointOffset < 0 || codePointOffset >= length(text)) {
            throw new IllegalArgumentException(
                    "offset " + codePointOffset + " is outside the document (len=" + length(text) + ")");
        }
        int line = 1;
        for (int i = 0; i < codePointOffset; i++) {
            if (codePointAt(text, i) == '\n') {
                line++;
            }
        }
        return line;
    }

    public static int codePointAt(String text, int codePointIndex) {
        return text.codePointAt(utf16Index(text, codePointIndex));
    }

    /** 1-based line range that contains the exact slice {@code [start, end)}. */
    public static int[] lineRange(String text, int start, int end) {
        if (!(0 <= start && start < end && end <= length(text))) {
            throw new IllegalArgumentException(
                    "bad slice [" + start + ", " + end + ") for a document of length " + length(text));
        }
        return new int[]{lineNumber(text, start), lineNumber(text, end - 1)};
    }

    public static boolean hasLoneSurrogate(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (i + 1 >= text.length() || !Character.isLowSurrogate(text.charAt(i + 1))) {
                    return true;
                }
                i++;
            } else if (Character.isLowSurrogate(c)) {
                return true;
            }
        }
        return false;
    }

    /** Проверка нормализованного документа: LF, без CR, без одиночных суррогатов, непустой. */
    public static void validateSourceText(String text, String label) {
        if (text.indexOf('\r') >= 0) {
            throw AnalysisException.data(
                    label + ": CRLF/CR found; the corpus must be LF-normalized");
        }
        if (hasLoneSurrogate(text)) {
            int offset = firstLoneSurrogate(text);
            throw AnalysisException.data(label + ": lone surrogate at offset " + offset);
        }
        if (text.isEmpty()) {
            throw AnalysisException.data(label + ": the document is empty");
        }
    }

    private static int firstLoneSurrogate(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (i + 1 >= text.length() || !Character.isLowSurrogate(text.charAt(i + 1))) {
                    return i;
                }
                i++;
            } else if (Character.isLowSurrogate(c)) {
                return i;
            }
        }
        return -1;
    }

    /** Строгое чтение UTF-8 с удалением BOM (аналог Python {@code utf-8-sig}). */
    public static String readUtf8(Path path) throws IOException {
        byte[] data = Files.readAllBytes(path);
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
        String text;
        try {
            text = decoder.decode(ByteBuffer.wrap(data)).toString();
        } catch (CharacterCodingException e) {
            throw new IOException(path + " is not valid UTF-8", e);
        }
        if (text.startsWith("\uFEFF")) {
            text = text.substring(1);
        }
        return text;
    }

    /** Количество слов: аналог Python {@code len(text.split())}. */
    public static int wordCount(String text) {
        int words = 0;
        boolean inWord = false;
        for (int i = 0; i < text.length(); ) {
            int cp = text.codePointAt(i);
            boolean space = Character.isWhitespace(cp) || Character.isSpaceChar(cp);
            if (space) {
                inWord = false;
            } else if (!inWord) {
                words++;
                inWord = true;
            }
            i += Character.charCount(cp);
        }
        return words;
    }

    /** Убирает завершающие {@code \n}: fixed-чанк не включает разделитель строки. */
    public static String stripTrailingNewlines(String text) {
        int end = text.length();
        while (end > 0 && text.charAt(end - 1) == '\n') {
            end--;
        }
        return text.substring(0, end);
    }

    /** Срез по code-point offsets, безопасный для интервалов, заканчивающихся в конце текста. */
    public static String sliceClamped(String text, int start, int end) {
        int cpLength = length(text);
        int safeStart = Math.max(0, Math.min(start, cpLength));
        int safeEnd = Math.max(safeStart, Math.min(end, cpLength));
        return substring(text, safeStart, safeEnd);
    }
}
