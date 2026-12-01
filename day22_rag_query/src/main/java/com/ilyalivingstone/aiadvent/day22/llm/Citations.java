package com.ilyalivingstone.aiadvent.day22.llm;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Citation parsing for RAG answers.
 *
 * <p>A citation is one decimal number in ASCII square brackets, e.g.
 * {@code [1]}, {@code [3]} or {@code [10]} (1..999). These are the only
 * formats documented for the model prompt. Extraction is mechanical and does
 * not infer citations from prose; range validity is checked separately by
 * {@link #allValid(List, int)}. Adjacent citations such as {@code [1][4]} are
 * extracted as two citations, while comma lists/ranges such as {@code [1, 3]}
 * are not citations.</p>
 *
 * <p>The parser does not treat the following as citations:</p>
 * <ul>
 *   <li>fenced code blocks (backtick or tilde fences, including the fence
 *       lines and an info string);</li>
 *   <li>inline code spans delimited by one or more backticks (same line);</li>
 *   <li>array/index expressions attached to an identifier or expression:
 *       {@code nameParts[0]}, {@code arr[2]}, {@code matrix[0][1]},
 *       {@code list.get(0)[1]}, {@code getValue()[1]};</li>
 *   <li>escaped brackets ({@code \[1]});</li>
 *   <li>comma lists/ranges such as {@code [1, 3]} or {@code [35, 45]} and
 *       whitespace/malformed forms such as {@code [ 1 ]}, {@code [abc]},
 *       {@code []}.</li>
 * </ul>
 *
 * <p>A real prose invalid citation such as {@code [0]} or an out-of-range
 * {@code [7]} is <strong>not</strong> hidden: it is extracted and rejected by
 * {@link #allValid(List, int)}.</p>
 */
public final class Citations {

    private static final Pattern CITATION = Pattern.compile("\\[(\\d{1,3})]");

    private Citations() {
    }

    /**
     * Extracts citation numbers in order of first appearance, without
     * duplicates. Numbers are not range-checked here: an out-of-range
     * citation is a finding, not a parsing error.
     */
    public static List<Integer> extract(String text) {
        if (text == null || text.isEmpty()) {
            return List.of();
        }
        String prose = maskCode(text);
        Matcher matcher = CITATION.matcher(prose);
        List<Integer> numbers = new ArrayList<>();
        while (matcher.find()) {
            if (isIndexExpression(prose, matcher.start())) {
                continue;
            }
            int number = Integer.parseInt(matcher.group(1));
            if (!numbers.contains(number)) {
                numbers.add(number);
            }
        }
        return List.copyOf(numbers);
    }

    /** All citations must be inside {@code 1..sources}; an empty list is vacuously valid. */
    public static boolean allValid(List<Integer> citedNumbers, int sources) {
        if (citedNumbers == null) {
            return true;
        }
        for (Integer number : citedNumbers) {
            if (number == null || number < 1 || number > sources) {
                return false;
            }
        }
        return true;
    }

    /** True when at least one citation points at a supplied chunk. */
    public static boolean anyValid(List<Integer> citedNumbers, int sources) {
        if (citedNumbers == null) {
            return false;
        }
        for (Integer number : citedNumbers) {
            if (number != null && number >= 1 && number <= sources) {
                return true;
            }
        }
        return false;
    }

    /**
     * Replaces fenced and inline code with spaces while keeping the text
     * length and line breaks stable, so regex match offsets still describe the
     * original answer. This makes code samples and array indexes inside them
     * invisible to citation extraction.
     */
    private static String maskCode(String text) {
        char[] chars = text.toCharArray();
        maskFencedCode(chars);
        maskInlineCode(chars);
        return new String(chars);
    }

    private static void maskFencedCode(char[] chars) {
        int lineStart = 0;
        Fence open = null;
        for (int i = 0; i <= chars.length; i++) {
            if (i < chars.length && chars[i] != '\n') {
                continue;
            }
            int lineEnd = i;
            if (open == null) {
                Fence candidate = openingFence(chars, lineStart, lineEnd);
                if (candidate != null) {
                    open = candidate;
                    maskRange(chars, lineStart, lineEnd);
                }
            } else {
                if (isClosingFence(chars, lineStart, lineEnd, open)) {
                    open = null;
                }
                maskRange(chars, lineStart, lineEnd);
            }
            lineStart = i + 1;
        }
    }

    private static Fence openingFence(char[] chars, int start, int end) {
        int pos = skipUpToThreeSpaces(chars, start, end);
        if (pos >= end) {
            return null;
        }
        char marker = chars[pos];
        if (marker != '`' && marker != '~') {
            return null;
        }
        int run = 0;
        while (pos + run < end && chars[pos + run] == marker) {
            run++;
        }
        if (run < 3) {
            return null;
        }
        return new Fence(marker, run);
    }

    private static boolean isClosingFence(char[] chars, int start, int end, Fence open) {
        int pos = skipUpToThreeSpaces(chars, start, end);
        if (pos >= end || chars[pos] != open.marker()) {
            return false;
        }
        int run = 0;
        while (pos + run < end && chars[pos + run] == open.marker()) {
            run++;
        }
        if (run < open.length()) {
            return false;
        }
        for (int i = pos + run; i < end; i++) {
            if (!Character.isWhitespace(chars[i])) {
                return false;
            }
        }
        return true;
    }

    private static int skipUpToThreeSpaces(char[] chars, int start, int end) {
        int pos = start;
        int spaces = 0;
        while (pos < end && chars[pos] == ' ' && spaces < 3) {
            pos++;
            spaces++;
        }
        return pos;
    }

    private static void maskInlineCode(char[] chars) {
        int i = 0;
        while (i < chars.length) {
            if (chars[i] != '`') {
                i++;
                continue;
            }
            int runStart = i;
            int run = 1;
            while (i + run < chars.length && chars[i + run] == '`') {
                run++;
            }
            int close = findClosingInlineFence(chars, i + run, run);
            if (close < 0) {
                i += run;
                continue;
            }
            maskRange(chars, runStart, close + run);
            i = close + run;
        }
    }

    private static int findClosingInlineFence(char[] chars, int from, int run) {
        for (int i = from; i < chars.length; i++) {
            char current = chars[i];
            if (current == '\n' || current == '\r') {
                return -1;
            }
            if (current != '`') {
                continue;
            }
            int length = 1;
            while (i + length < chars.length && chars[i + length] == '`') {
                length++;
            }
            if (length == run) {
                return i;
            }
            i += length - 1;
        }
        return -1;
    }

    private static void maskRange(char[] chars, int from, int toExclusive) {
        for (int i = from; i < toExclusive; i++) {
            if (chars[i] != '\n') {
                chars[i] = ' ';
            }
        }
    }

    /**
     * True when the bracket is an array/index expression such as
     * {@code nameParts[0]}, {@code matrix[0][1]}, {@code getValue()[1]} or
     * {@code list.get(0)[1]}, rather than a prose citation {@code [n]}.
     *
     * <p>Indexes chained after another bracket are resolved by looking at the
     * preceding bracket: {@code matrix[0][1]} is an index chain, while
     * {@code [1][4]} is two adjacent prose citations. Method-call indexes use
     * the matching parenthesis and the token before it ({@code getValue()} is
     * code, a standalone prose parenthesis is not). Only ASCII identifier
     * characters participate in the heuristic: Java array indexes in the
     * corpus are ASCII, while Cyrillic prose text immediately followed by
     * {@code [1]} remains a citation. Code spans/fences were masked before
     * this check.</p>
     */
    private static boolean isIndexExpression(String text, int bracketStart) {
        if (bracketStart == 0) {
            return false;
        }
        char previous = text.charAt(bracketStart - 1);
        if (previous == '\\') {
            return true;
        }
        if (previous == ']') {
            int previousBracket = matchingOpen(text, bracketStart - 1, '[', ']');
            return previousBracket < 0 || isIndexExpression(text, previousBracket);
        }
        if (previous == ')') {
            int openParen = matchingOpen(text, bracketStart - 1, '(', ')');
            return openParen < 0 || isExpressionStart(text, openParen);
        }
        if (previous == '}') {
            int openBrace = matchingOpen(text, bracketStart - 1, '{', '}');
            return openBrace < 0 || isExpressionStart(text, openBrace);
        }
        return isAsciiIdentifierPart(previous);
    }

    /**
     * Finds the matching opening delimiter for a closing delimiter at
     * {@code closeIndex}. The input was already code-masked, so braces inside
     * code spans/fences cannot confuse the depth count.
     */
    private static int matchingOpen(String text, int closeIndex, char open, char close) {
        int depth = 0;
        for (int i = closeIndex; i >= 0; i--) {
            char current = text.charAt(i);
            if (current == close) {
                depth++;
            } else if (current == open) {
                depth--;
                if (depth == 0) {
                    return i;
                }
            }
        }
        return -1;
    }

    /**
     * True when the opening delimiter starts an expression/method call, e.g.
     * {@code getValue()} or {@code list.get(0)}, so a following bracket is an
     * index. A standalone prose parenthesis, e.g. {@code (see above)}, does
     * not make the following {@code [n]} an index.
     */
    private static boolean isExpressionStart(String text, int openIndex) {
        if (openIndex <= 0) {
            return false;
        }
        char before = text.charAt(openIndex - 1);
        return isAsciiIdentifierPart(before)
                || before == ']'
                || before == ')'
                || before == '}'
                || before == '.';
    }

    private static boolean isAsciiIdentifierPart(char value) {
        return (value >= 'a' && value <= 'z')
                || (value >= 'A' && value <= 'Z')
                || (value >= '0' && value <= '9')
                || value == '_'
                || value == '$';
    }

    private record Fence(char marker, int length) {
    }
}
