package com.ilyalivingstone.aiadvent.day21.chunk;

import com.ilyalivingstone.aiadvent.day21.model.RawChunk;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Нарезка Markdown: заголовки уровней 1–3 задают границы чанков, путь
 * заголовков становится заголовком чанка. Заголовки внутри блоков кода
 * (``` / ~~~) игнорируются. Слишком длинные секции дополнительно режутся по
 * абзацам, чтобы не раздувать BM25-документы.
 */
public final class MarkdownChunker {

    private static final Pattern HEADING = Pattern.compile("^(#{1,6})\\s+(.+?)\\s*#*\\s*$");

    private final int maxChars;

    public MarkdownChunker(int maxChars) {
        this.maxChars = Math.max(500, maxChars);
    }

    public List<RawChunk> chunk(String fileName, List<String> lines) {
        List<Boundary> boundaries = new ArrayList<>();
        boundaries.add(new Boundary(1, stripExtension(fileName)));
        List<Heading> stack = new ArrayList<>();
        String fence = null;

        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            String trimmed = line.trim();
            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                String marker = trimmed.substring(0, 3);
                if (fence == null) {
                    fence = marker;
                } else if (fence.equals(marker)) {
                    fence = null;
                }
                continue;
            }
            if (fence != null) {
                continue;
            }
            Matcher matcher = HEADING.matcher(line);
            if (!matcher.matches() || line.startsWith(" ")) {
                continue;
            }
            int level = matcher.group(1).length();
            String text = matcher.group(2).trim();
            if (level > 3) {
                continue;
            }
            while (!stack.isEmpty() && stack.get(stack.size() - 1).level >= level) {
                stack.remove(stack.size() - 1);
            }
            stack.add(new Heading(level, text));
            boundaries.add(new Boundary(i + 1, headingPath(stack, text)));
        }

        List<RawChunk> result = new ArrayList<>();
        for (int b = 0; b < boundaries.size(); b++) {
            int start = boundaries.get(b).startLine;
            int end = (b + 1 < boundaries.size()) ? boundaries.get(b + 1).startLine - 1 : lines.size();
            start = skipBlankForward(lines, start, end);
            end = skipBlankBackward(lines, start, end);
            if (start > end) {
                continue;
            }
            String title = boundaries.get(b).title;
            List<int[]> parts = splitByBlocks(lines, start, end, maxChars);
            int part = 1;
            for (int[] range : parts) {
                String partTitle = parts.size() == 1 ? title : title + " [часть " + part + "/" + parts.size() + "]";
                String text = String.join("\n", lines.subList(range[0] - 1, range[1]));
                if (text.isBlank()) {
                    continue;
                }
                result.add(new RawChunk(range[0], range[1], "doc-section", title, null, partTitle,
                        parts.size() > 1 ? "split" : null, text));
                part++;
            }
        }
        return result;
    }

    private static int skipBlankForward(List<String> lines, int start, int end) {
        int s = start;
        while (s <= end && lines.get(s - 1).isBlank()) {
            s++;
        }
        return s;
    }

    private static int skipBlankBackward(List<String> lines, int start, int end) {
        int e = end;
        while (e >= start && lines.get(e - 1).isBlank()) {
            e--;
        }
        return e;
    }

    private List<int[]> splitByBlocks(List<String> lines, int start, int end, int limit) {
        String full = String.join("\n", lines.subList(start - 1, end));
        if (full.length() <= limit) {
            return List.of(new int[]{start, end});
        }
        // режем по пустым строкам, сохраняя исходные номера
        List<int[]> blocks = new ArrayList<>();
        int blockStart = start;
        for (int i = start; i <= end; i++) {
            boolean last = i == end;
            boolean blank = lines.get(i - 1).isBlank();
            if (blank || last) {
                int blockEnd = blank ? i - 1 : i;
                if (blockEnd >= blockStart) {
                    blocks.add(new int[]{blockStart, blockEnd});
                }
                blockStart = i + 1;
            }
        }
        List<int[]> parts = new ArrayList<>();
        int currentStart = blocks.get(0)[0];
        int currentEnd = blocks.get(0)[1];
        for (int i = 1; i < blocks.size(); i++) {
            int candidateEnd = blocks.get(i)[1];
            String candidate = String.join("\n", lines.subList(currentStart - 1, candidateEnd));
            if (candidate.length() > limit && currentEnd >= currentStart) {
                parts.add(new int[]{currentStart, currentEnd});
                currentStart = blocks.get(i)[0];
            }
            currentEnd = candidateEnd;
        }
        parts.add(new int[]{currentStart, currentEnd});
        return parts;
    }

    private static String headingPath(List<Heading> stack, String current) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < stack.size() - 1; i++) {
            sb.append(stack.get(i).text).append(" > ");
        }
        sb.append(current);
        return sb.toString();
    }

    private static String stripExtension(String fileName) {
        int dot = fileName.lastIndexOf('.');
        return dot > 0 ? fileName.substring(0, dot) : fileName;
    }

    private record Boundary(int startLine, String title) {
    }

    private record Heading(int level, String text) {
    }
}
