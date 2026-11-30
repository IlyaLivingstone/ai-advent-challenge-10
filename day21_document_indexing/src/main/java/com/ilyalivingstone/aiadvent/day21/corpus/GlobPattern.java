package com.ilyalivingstone.aiadvent.day21.corpus;

import java.util.List;
import java.util.regex.Pattern;

/**
 * Glob-правила исключений, совместимые с Python-реализацией:
 * {@code **} пересекает каталоги, {@code *} — только внутри сегмента,
 * шаблон без {@code /} применяется к basename на любой глубине.
 */
public final class GlobPattern {

    private GlobPattern() {
    }

    public static Pattern compile(String glob) {
        String prefix = glob.contains("/") ? "^" : "^(?:.*/)?";
        StringBuilder regex = new StringBuilder(prefix);
        int index = 0;
        while (index < glob.length()) {
            char c = glob.charAt(index);
            if (c == '*') {
                if (glob.startsWith("**/", index)) {
                    regex.append("(?:.*/)?");
                    index += 3;
                } else if (glob.startsWith("**", index)) {
                    regex.append(".*");
                    index += 2;
                } else {
                    regex.append("[^/]*");
                    index++;
                }
            } else if (c == '?') {
                regex.append("[^/]");
                index++;
            } else {
                regex.append(Pattern.quote(String.valueOf(c)));
                index++;
            }
        }
        regex.append('$');
        return Pattern.compile(regex.toString());
    }

    /** Возвращает первый совпавший шаблон или {@code null}. */
    public static String matchesAny(String relativePosix, List<String> patterns) {
        for (String pattern : patterns) {
            if (compile(pattern).matcher(relativePosix).matches()) {
                return pattern;
            }
        }
        return null;
    }
}
