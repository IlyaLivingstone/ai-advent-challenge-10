package com.ilyalivingstone.aiadvent.day21.chunk;

import com.ilyalivingstone.aiadvent.day21.model.RawChunk;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Нарезка PlantUML/Mermaid-диаграмм на читаемые текстовые чанки.
 *
 * <p>Диаграмма — это документ: искать в ней нужно не картинку, а текст схемы
 * (участники, этапы, сообщения). Поэтому файл индексируется как {@code type=doc}
 * с {@code symbolKind=sequence|diagram}, а не как бинарный артефакт. Границы
 * чанков — директивы {@code group}/{@code subgraph}; если группа длиннее лимита,
 * она режется по строкам. Текст чанка — ровно исходные строки (без обёрток),
 * чтобы ссылка {@code path:lines} открывала ровно то, что показано в evidence.</p>
 *
 * <p>{@code sequence-rc-f-to-abs.puml} из docs/architecture даёт 2–3 чанка
 * (~2–3 тыс. символов), так что evidence одного файла успевает показать всю
 * цепочку этапов transport → … → abs-adapter.</p>
 */
public final class DiagramChunker {

    private static final Pattern TITLE = Pattern.compile("^\\s*title\\s*:?\\s*(.+?)\\s*$");
    private static final Pattern GROUP = Pattern.compile("^\\s*(?:group|subgraph)\\s+(.+?)\\s*$");
    private static final Pattern MERMAID_SEQUENCE = Pattern.compile("(?i)^\\s*sequenceDiagram\\b.*$");
    private static final Pattern PARTICIPANT = Pattern.compile(
            "(?i)^\\s*(?:actor|participant|boundary|control|entity|database|collections|queue)\\b.*$");

    private final int maxChars;

    public DiagramChunker(int maxChars) {
        this.maxChars = Math.max(200, maxChars);
    }

    public List<RawChunk> chunk(String fileName, List<String> lines) {
        String stem = stripExtension(fileName);
        String documentTitle = findTitle(lines);
        String baseTitle = documentTitle == null || documentTitle.isBlank()
                ? stem : stem + " — " + documentTitle;
        String symbolKind = isSequence(fileName, lines) ? "sequence" : "diagram";
        if (lines.isEmpty()) {
            return List.of(new RawChunk(1, 1, symbolKind, stem, null, baseTitle, null, ""));
        }

        List<int[]> segments = segments(lines);
        List<RawChunk> chunks = new ArrayList<>();
        List<int[]> current = new ArrayList<>();
        int currentChars = 0;
        for (int[] segment : segments) {
            int segmentChars = chars(lines, segment[0], segment[1]);
            if (!current.isEmpty() && currentChars + segmentChars > maxChars) {
                chunks.add(emit(baseTitle, symbolKind, stem, lines, current));
                current = new ArrayList<>();
                currentChars = 0;
            }
            if (segmentChars > maxChars) {
                if (!current.isEmpty()) {
                    chunks.add(emit(baseTitle, symbolKind, stem, lines, current));
                    current = new ArrayList<>();
                    currentChars = 0;
                }
                chunks.addAll(splitLong(baseTitle, symbolKind, stem, lines, segment[0], segment[1]));
                continue;
            }
            current.add(segment);
            currentChars += segmentChars;
        }
        if (!current.isEmpty()) {
            chunks.add(emit(baseTitle, symbolKind, stem, lines, current));
        }
        if (chunks.isEmpty()) {
            int end = Math.max(1, lines.size());
            chunks.add(emit(baseTitle, symbolKind, stem, lines, List.of(new int[]{1, end})));
        }
        return chunks;
    }

    /** Сегменты по границам group/subgraph: каждый начинается с директивы группы. */
    private List<int[]> segments(List<String> lines) {
        List<int[]> segments = new ArrayList<>();
        int start = 1;
        for (int i = 1; i <= lines.size(); i++) {
            if (i > start && GROUP.matcher(lines.get(i - 1)).matches()) {
                segments.add(new int[]{start, i - 1});
                start = i;
            }
        }
        if (start <= lines.size()) {
            segments.add(new int[]{start, lines.size()});
        }
        return segments;
    }

    private List<RawChunk> splitLong(String baseTitle, String symbolKind, String stem,
                                     List<String> lines, int startLine, int endLine) {
        List<RawChunk> result = new ArrayList<>();
        int start = startLine;
        while (start <= endLine) {
            int end = start;
            int chars = 0;
            while (end <= endLine) {
                int next = lines.get(end - 1).length() + 1;
                if (end > start && chars + next > maxChars) {
                    break;
                }
                chars += next;
                end++;
            }
            end = Math.max(start, end - 1);
            result.add(emit(baseTitle, symbolKind, stem, lines, List.of(new int[]{start, end})));
            start = end + 1;
        }
        return result;
    }

    private RawChunk emit(String baseTitle, String symbolKind, String stem,
                          List<String> lines, List<int[]> packed) {
        int start = packed.get(0)[0];
        int end = packed.get(packed.size() - 1)[1];
        String text = String.join("\n", lines.subList(start - 1, end));
        String group = firstGroup(lines, start, end);
        String symbol = group == null ? stem : group;
        String title = group == null ? baseTitle : baseTitle + " › " + group;
        String note = packed.size() > 1 || (end - start + 1) < lines.size() ? "split" : null;
        return new RawChunk(start, end, symbolKind, symbol, null, title, note, text);
    }

    private static String firstGroup(List<String> lines, int start, int end) {
        for (int i = start; i <= end; i++) {
            Matcher matcher = GROUP.matcher(lines.get(i - 1));
            if (matcher.matches()) {
                return matcher.group(1).trim();
            }
        }
        return null;
    }

    private static int chars(List<String> lines, int start, int end) {
        int chars = 0;
        for (int i = start; i <= end; i++) {
            chars += lines.get(i - 1).length() + 1;
        }
        return chars;
    }

    private static String findTitle(List<String> lines) {
        for (String line : lines) {
            Matcher matcher = TITLE.matcher(line);
            if (matcher.matches()) {
                String title = matcher.group(1).trim();
                if (!title.isEmpty()) {
                    return title;
                }
            }
        }
        return null;
    }

    private static boolean isSequence(String fileName, List<String> lines) {
        String lower = fileName.toLowerCase(Locale.ROOT);
        if (lower.contains("sequence")) {
            return true;
        }
        for (String line : lines) {
            if (MERMAID_SEQUENCE.matcher(line).matches() || PARTICIPANT.matcher(line).matches()) {
                return true;
            }
        }
        return false;
    }

    private static String stripExtension(String fileName) {
        int dot = fileName.lastIndexOf('.');
        return dot > 0 ? fileName.substring(0, dot) : fileName;
    }
}
