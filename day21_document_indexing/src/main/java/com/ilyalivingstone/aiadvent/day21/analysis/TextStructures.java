package com.ilyalivingstone.aiadvent.day21.analysis;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Структурные единицы исходника для сравнения стратегий: Markdown-таблицы и
 * списки, эвристические Java-методы, границы предложений и объявлений.
 *
 * <p>Смещения внутри этого класса — UTF-16 индексы Java-строк; публичные
 * метрики пересчитывают их в code points на границе. Эвристики намеренно
 * совпадают с Python-реализацией текущего дня.</p>
 */
public final class TextStructures {

    private static final Set<String> SENTENCE_TERMINATORS = Set.of(".", "!", "?", "…");
    private static final Pattern HEADING = Pattern.compile("(?m)^#{1,6}\\s+\\S");
    private static final Pattern LIST_ITEM = Pattern.compile(
            "^(\\s{0,3})([-*+•·]|\\d{1,9}[.)])\\s+\\S");
    private static final Pattern TABLE_SEPARATOR = Pattern.compile(
            "^\\s*\\|?\\s*:?-{2,}:?\\s*(?:\\|\\s*:?-{2,}:?\\s*)+\\|?\\s*$");
    private static final Pattern DECLARATION_PREFIX = Pattern.compile(
            "^\\s*(?:"
                    + "@\\w+"
                    + "|(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\\b"
                    + "|(?:class|interface|enum|record|package|import)\\b"
                    + "|(?:[\\w$.<>\\[\\],?]+\\s+)+[\\w$]+\\s*\\("
                    + ")");
    private static final Set<String> JAVA_CONTROL = Set.of(
            "if", "for", "while", "switch", "catch", "synchronized", "try", "do",
            "return", "new", "throw", "assert", "case", "else", "record");
    private static final Set<String> JAVA_MODIFIERS = Set.of(
            "public", "protected", "private", "static", "final", "abstract",
            "synchronized", "native", "default", "strictfp");

    /** Строка без завершающего {@code \n}. */
    public record Line(int startUtf16, int endUtf16, String content) {
    }

    /** Диапазон конструкции в UTF-16 индексах. */
    public record Span(int startUtf16, int endUtf16, String description) {
    }

    private TextStructures() {
    }

    public static List<Line> lineEntries(String text) {
        List<Line> entries = new ArrayList<>();
        int start = 0;
        for (int index = 0; index < text.length(); index++) {
            if (text.charAt(index) == '\n') {
                entries.add(new Line(start, index, text.substring(start, index)));
                start = index + 1;
            }
        }
        entries.add(new Line(start, text.length(), text.substring(start)));
        return entries;
    }

    public static List<Span> tableBlocks(String text) {
        List<Line> entries = lineEntries(text);
        List<Span> blocks = new ArrayList<>();
        int index = 0;
        while (index < entries.size()) {
            if (isTableRow(entries.get(index).content())) {
                int end = index;
                while (end < entries.size() && isTableRow(entries.get(end).content())) {
                    end++;
                }
                boolean hasSeparator = false;
                for (int cursor = index; cursor < end; cursor++) {
                    if (TABLE_SEPARATOR.matcher(entries.get(cursor).content()).matches()) {
                        hasSeparator = true;
                        break;
                    }
                }
                if (hasSeparator && end - index >= 2) {
                    blocks.add(new Span(entries.get(index).startUtf16(),
                            entries.get(end - 1).endUtf16(),
                            "markdown table rows " + (index + 1) + "-" + end));
                }
                index = end;
            } else {
                index++;
            }
        }
        return blocks;
    }

    private static boolean isTableRow(String content) {
        int pipes = 0;
        for (int index = 0; index < content.length(); index++) {
            if (content.charAt(index) == '|') {
                pipes++;
            }
        }
        return pipes >= 2;
    }

    public static List<Span> listBlocks(String text) {
        List<Line> entries = lineEntries(text);
        List<Span> blocks = new ArrayList<>();
        int index = 0;
        while (index < entries.size()) {
            if (!LIST_ITEM.matcher(entries.get(index).content()).find()) {
                index++;
                continue;
            }
            int start = index;
            int lastItem = index;
            int cursor = index + 1;
            while (cursor < entries.size()) {
                String content = entries.get(cursor).content();
                if (content.isBlank()) {
                    break;
                }
                if (LIST_ITEM.matcher(content).find()) {
                    lastItem = cursor;
                    cursor++;
                    continue;
                }
                int indent = 0;
                while (indent < content.length() && content.charAt(indent) == ' ') {
                    indent++;
                }
                if (indent >= 2) {
                    cursor++;
                    continue;
                }
                break;
            }
            int endLine = Math.max(lastItem, cursor - 1);
            blocks.add(new Span(entries.get(start).startUtf16(), entries.get(endLine).endUtf16(),
                    "markdown list lines " + (start + 1) + "-" + (endLine + 1)));
            index = Math.max(cursor, start + 1);
        }
        return blocks;
    }

    /** Маскирует комментарии и строковые/символьные литералы, сохраняя offsets и переводы строк. */
    static String maskJava(String text) {
        char[] chars = text.toCharArray();
        int index = 0;
        int length = text.length();
        while (index < length) {
            if (text.startsWith("//", index)) {
                while (index < length && text.charAt(index) != '\n') {
                    chars[index] = ' ';
                    index++;
                }
            } else if (text.startsWith("/*", index)) {
                chars[index] = ' ';
                chars[index + 1] = ' ';
                index += 2;
                while (index < length && !text.startsWith("*/", index)) {
                    if (text.charAt(index) != '\n') {
                        chars[index] = ' ';
                    }
                    index++;
                }
                if (index < length) {
                    chars[index] = ' ';
                    chars[index + 1] = ' ';
                    index += 2;
                }
            } else if (text.charAt(index) == '"') {
                chars[index] = ' ';
                index++;
                while (index < length) {
                    if (text.charAt(index) == '\\') {
                        chars[index] = ' ';
                        if (index + 1 < length && text.charAt(index + 1) != '\n') {
                            chars[index + 1] = ' ';
                        }
                        index += 2;
                        continue;
                    }
                    if (text.charAt(index) == '"') {
                        chars[index] = ' ';
                        index++;
                        break;
                    }
                    if (text.charAt(index) != '\n') {
                        chars[index] = ' ';
                    }
                    index++;
                }
            } else if (text.charAt(index) == '\'') {
                chars[index] = ' ';
                index++;
                while (index < length) {
                    if (text.charAt(index) == '\\') {
                        chars[index] = ' ';
                        if (index + 1 < length && text.charAt(index + 1) != '\n') {
                            chars[index + 1] = ' ';
                        }
                        index += 2;
                        continue;
                    }
                    if (text.charAt(index) == '\'') {
                        chars[index] = ' ';
                        index++;
                        break;
                    }
                    if (text.charAt(index) != '\n') {
                        chars[index] = ' ';
                    }
                    index++;
                }
            } else {
                index++;
            }
        }
        return new String(chars);
    }

    /** Эвристические диапазоны тел Java-методов/конструкторов. */
    public static List<Span> javaMethodRanges(String text) {
        String masked = maskJava(text);
        List<Line> entries = lineEntries(text);
        List<Integer> starts = new ArrayList<>();
        for (Line entry : entries) {
            starts.add(entry.startUtf16());
        }
        int[] depth = new int[masked.length()];
        int currentDepth = 0;
        for (int index = 0; index < masked.length(); index++) {
            depth[index] = currentDepth;
            char c = masked.charAt(index);
            if (c == '{') {
                currentDepth++;
            } else if (c == '}') {
                currentDepth = Math.max(0, currentDepth - 1);
            }
        }
        List<Span> ranges = new ArrayList<>();
        int index = 0;
        while (index < masked.length()) {
            if (masked.charAt(index) != '(' || depth[index] < 1) {
                index++;
                continue;
            }
            int cursor = index - 1;
            while (cursor >= 0 && (masked.charAt(cursor) == ' ' || masked.charAt(cursor) == '\t'
                    || masked.charAt(cursor) == '\n')) {
                cursor--;
            }
            int nameEnd = cursor + 1;
            while (cursor >= 0 && (Character.isLetterOrDigit(masked.charAt(cursor))
                    || masked.charAt(cursor) == '_' || masked.charAt(cursor) == '$')) {
                cursor--;
            }
            String name = masked.substring(cursor + 1, nameEnd);
            if (name.isEmpty() || JAVA_CONTROL.contains(name)
                    || !(Character.isLetter(name.charAt(0)) || name.charAt(0) == '_'
                    || name.charAt(0) == '$')) {
                index++;
                continue;
            }
            int before = cursor;
            while (before >= 0 && (masked.charAt(before) == ' ' || masked.charAt(before) == '\t'
                    || masked.charAt(before) == '\n')) {
                before--;
            }
            int previousEnd = before + 1;
            while (before >= 0 && (Character.isLetterOrDigit(masked.charAt(before))
                    || masked.charAt(before) == '_' || masked.charAt(before) == '$')) {
                before--;
            }
            String previousWord = masked.substring(before + 1, previousEnd);
            if (Set.of("new", "class", "interface", "enum", "record").contains(previousWord)) {
                index++;
                continue;
            }
            int close = index + 1;
            int nesting = 0;
            while (close < masked.length()) {
                if (masked.charAt(close) == '(') {
                    nesting++;
                } else if (masked.charAt(close) == ')') {
                    if (nesting == 0) {
                        break;
                    }
                    nesting--;
                }
                close++;
            }
            if (close >= masked.length()) {
                index++;
                continue;
            }
            int after = close + 1;
            while (after < masked.length() && (masked.charAt(after) == ' ' || masked.charAt(after) == '\t'
                    || masked.charAt(after) == '\n')) {
                after++;
            }
            if (masked.startsWith("throws", after)) {
                after += 6;
                while (after < masked.length() && masked.charAt(after) != '{'
                        && masked.charAt(after) != ';') {
                    after++;
                }
            }
            if (after >= masked.length() || masked.charAt(after) != '{') {
                index = close + 1;
                continue;
            }
            int openBrace = after;
            int level = 0;
            int end = openBrace;
            while (end < masked.length()) {
                if (masked.charAt(end) == '{') {
                    level++;
                } else if (masked.charAt(end) == '}') {
                    level--;
                    if (level == 0) {
                        end++;
                        break;
                    }
                }
                end++;
            }
            if (end <= openBrace) {
                index = close + 1;
                continue;
            }
            int nameLine = Math.max(0, upperBound(starts, cursor + 1) - 1);
            int startLine = nameLine;
            while (startLine > 0) {
                String previous = entries.get(startLine - 1).content().strip();
                String current = entries.get(startLine).content().strip();
                if (previous.isEmpty()) {
                    break;
                }
                if (previous.startsWith("@") || previous.startsWith("public ")
                        || previous.startsWith("protected ") || previous.startsWith("private ")
                        || previous.startsWith("static ")) {
                    startLine--;
                    continue;
                }
                if (JAVA_MODIFIERS.contains(previous) && !current.startsWith("@")) {
                    startLine--;
                    continue;
                }
                if (!previous.endsWith(";") && !previous.endsWith("{") && !previous.endsWith("}")
                        && !previous.startsWith("*") && !previous.startsWith("/*")
                        && !previous.startsWith("//") && !current.startsWith("@")) {
                    startLine--;
                    continue;
                }
                break;
            }
            int startLineNumber = startLine + 1;
            int endLineNumber = Math.max(startLineNumber, upperBound(starts, end - 1));
            ranges.add(new Span(entries.get(startLine).startUtf16(), end,
                    "Java method body (lines " + startLineNumber + "-" + endLineNumber + ")"));
            index = close + 1;
        }
        return ranges;
    }

    private static int upperBound(List<Integer> sorted, int value) {
        int low = 0;
        int high = sorted.size();
        while (low < high) {
            int middle = (low + high) >>> 1;
            if (sorted.get(middle) <= value) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        return low;
    }

    /** Чистая граница предложения/абзаца в code-point offset. */
    public static boolean isSentenceBoundary(String text, int codePointOffset) {
        int length = CodePoints.length(text);
        if (codePointOffset <= 0 || codePointOffset >= length) {
            return true;
        }
        int offset = CodePoints.utf16Index(text, codePointOffset);
        boolean atLineBreak = text.charAt(offset - 1) == '\n' || text.charAt(offset) == '\n';
        if (atLineBreak) {
            int previousEnd = text.charAt(offset - 1) == '\n' ? offset - 1 : offset;
            int previousStart = previousEnd == 0
                    ? 0 : text.lastIndexOf('\n', previousEnd - 1) + 1;
            String previousLine = text.substring(previousStart, previousEnd);
            int nextStart = text.charAt(offset) == '\n' ? offset + 1 : offset;
            int nextEnd = text.indexOf('\n', nextStart);
            String nextLine = text.substring(nextStart, nextEnd == -1 ? text.length() : nextEnd);
            if (previousLine.isBlank()) {
                return true;
            }
            if (isStructuralLine(previousLine) || isStructuralLine(nextLine)) {
                return true;
            }
            return endsSentence(previousLine);
        }
        int left = offset - 1;
        while (left >= 0 && (text.charAt(left) == ' ' || text.charAt(left) == '\t')) {
            left--;
        }
        int right = offset;
        while (right < text.length() && (text.charAt(right) == ' ' || text.charAt(right) == '\t')) {
            right++;
        }
        if (left < 0) {
            return true;
        }
        char leftChar = text.charAt(left);
        if (SENTENCE_TERMINATORS.contains(String.valueOf(leftChar))) {
            boolean spaceBefore = text.charAt(offset - 1) == ' ' || text.charAt(offset - 1) == '\t';
            return right >= text.length() || right > offset || spaceBefore;
        }
        return false;
    }

    private static boolean isStructuralLine(String line) {
        String stripped = line.stripLeading();
        return stripped.matches("^(?:#{1,6}\\s|[-*+•·]\\s|\\d{1,9}[.)]\\s|\\||```|~~~).*");
    }

    private static boolean endsSentence(String line) {
        String stripped = line.stripTrailing();
        while (!stripped.isEmpty() && "\"»”".indexOf(stripped.charAt(stripped.length() - 1)) >= 0) {
            stripped = stripped.substring(0, stripped.length() - 1).stripTrailing();
        }
        return !stripped.isEmpty()
                && SENTENCE_TERMINATORS.contains(String.valueOf(stripped.charAt(stripped.length() - 1)));
    }

    public static boolean hasHeading(String text) {
        return HEADING.matcher(text).find();
    }

    /** Начинается ли текст с Java-объявления (после комментариев и пустых строк). */
    public static boolean hasDeclarationPrefix(String text) {
        boolean inBlockComment = false;
        for (String line : text.split("\n", -1)) {
            String stripped = line.strip();
            if (stripped.isEmpty()) {
                continue;
            }
            if (inBlockComment) {
                int end = stripped.indexOf("*/");
                if (end >= 0) {
                    inBlockComment = false;
                    stripped = stripped.substring(end + 2).strip();
                    if (stripped.isEmpty()) {
                        continue;
                    }
                } else {
                    continue;
                }
            }
            if (stripped.startsWith("//")) {
                continue;
            }
            if (stripped.startsWith("/*")) {
                int end = stripped.indexOf("*/");
                if (end < 0) {
                    inBlockComment = true;
                    continue;
                }
                stripped = stripped.substring(end + 2).strip();
                if (stripped.isEmpty()) {
                    continue;
                }
            }
            return DECLARATION_PREFIX.matcher(stripped).find();
        }
        return false;
    }
}
