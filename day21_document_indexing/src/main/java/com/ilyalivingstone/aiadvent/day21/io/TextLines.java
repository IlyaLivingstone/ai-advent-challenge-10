package com.ilyalivingstone.aiadvent.day21.io;

import java.util.ArrayList;
import java.util.List;

/**
 * Работа с номерами строк и code-point offsets.
 *
 * <p>Контракт дня 21: {@code startLine}/{@code endLine} — 1-based inclusive,
 * а {@code startChar}/{@code endChar} — смещения в Unicode code points
 * (как в Python-реализации). Java-строки индексируются в UTF-16, поэтому
 * пересчёт делается явно.</p>
 */
public final class TextLines {

    private TextLines() {
    }

    /** Границы чанка: UTF-16-индексы и точный текст среза. */
    public record Slice(int startUtf16, int endUtf16, String text) {
    }

    /** Позиции начала каждой строки (UTF-16) плюс позиция после последнего {@code \n}. */
    public static List<Integer> lineStarts(String text) {
        List<Integer> starts = new ArrayList<>();
        starts.add(0);
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) == '\n') {
                starts.add(i + 1);
            }
        }
        return starts;
    }

    /** Точный срез по 1-based inclusive диапазону строк; контракт совпадает с Python slice_by_lines. */
    public static Slice sliceByLines(String text, int startLine, int endLine) {
        List<Integer> starts = lineStarts(text);
        if (startLine < 1 || endLine < startLine) {
            throw new IllegalArgumentException("invalid line range " + startLine + "-" + endLine);
        }
        if (endLine > starts.size()) {
            throw new IllegalArgumentException("line range " + startLine + "-" + endLine
                    + " is outside the document (" + starts.size() + " line starts)");
        }
        int start = starts.get(startLine - 1);
        int end = endLine < starts.size() ? starts.get(endLine) - 1 : text.length();
        if (end < start) {
            end = start;
        }
        return new Slice(start, end, text.substring(start, end));
    }

    /** Смещение в code points для UTF-16-индекса. */
    public static int codePointOffset(String text, int utf16Index) {
        return text.codePointCount(0, utf16Index);
    }

    /** Длина в code points (для manifest {@code chars}). */
    public static int codePointLength(String text) {
        return text.codePointCount(0, text.length());
    }

    /** Количество переводов строк — контракт manifest-поля {@code lines}. */
    public static int countNewlines(String text) {
        int count = 0;
        for (int i = 0; i < text.length(); i++) {
            if (text.charAt(i) == '\n') {
                count++;
            }
        }
        return count;
    }
}
