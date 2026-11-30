package com.ilyalivingstone.aiadvent.day21.corpus;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Поиск секретоподобных конструкций до записи документа в корпус.
 * Правила совпадают с Python-реализацией текущего дня.
 */
public final class SecretScanner {

    private record Rule(String name, Pattern pattern) {
    }

    private static final List<Rule> RULES = List.of(
            new Rule("private-key", Pattern.compile("-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----")),
            new Rule("aws-access-key", Pattern.compile("\\bAKIA[0-9A-Z]{16}\\b")),
            new Rule("credentials-in-url", Pattern.compile(
                    "\\b[a-z][a-z0-9+.-]*://[^\\s/:@]+:[^\\s/@]+@", Pattern.CASE_INSENSITIVE)),
            new Rule("literal-secret", Pattern.compile(
                    "(?i)\\b(?:password|passwd|secret|api[_-]?key|access[_-]?token)\\s*[:=]\\s*[\"'][^\"'\\s]{8,}[\"']")));

    private SecretScanner() {
    }

    public static List<String> scan(String text) {
        List<String> findings = new ArrayList<>();
        for (Rule rule : RULES) {
            if (rule.pattern().matcher(text).find()) {
                findings.add(rule.name());
            }
        }
        findings.sort(String::compareTo);
        return List.copyOf(findings);
    }
}
