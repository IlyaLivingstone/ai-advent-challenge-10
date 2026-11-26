package com.ilyalivingstone.aiadvent.day19;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * Детерминированное извлечение явно сформулированных фактов из сообщения.
 *
 * <p>Модель может вернуть произвольные ключи, а может недоступна. Этот компонент
 * распознаёт явные конструкции вида «срок: 20 декабря», «статус — согласован»,
 * «решение: ...», «временный факт: ...». Ключи остаются «сырыми»: канонизацию и
 * разрешение конфликтов всё равно выполняет {@link MemoryStore} через
 * {@link MemoryRuleRegistry}.</p>
 */
@Component
public class MemoryHeuristicExtractor {

    private record Rule(Pattern pattern, String key) {
    }

    private static final List<Rule> RULES = List.of(
            rule("(?iu)(?:срок|дедлайн)(?:\\s+проекта)?\\s*(?:[:—\\-=]|теперь|"
                    + "сдвинул[а-яё]*|сдвинут[а-яё]*|перенес[а-яё]*|измен[а-яё]*|обновл[а-яё]*|стал[а-яё]*)"
                    + "\\s*(?:на\\s+)?([^.;\\n]{1,200})", "срок"),
            rule("(?iu)статус(?:\\s+проекта)?\\s*(?:[:—\\-=]|теперь|"
                    + "измен[а-яё]*|обновл[а-яё]*|стал[а-яё]*)\\s*(?:на\\s+)?([^.;\\n]{1,200})",
                    "статус"),
            rule("(?iu)версия(?:\\s+проекта)?\\s*(?:[:—\\-=]|теперь|"
                    + "измен[а-яё]*|обновл[а-яё]*|стал[а-яё]*)\\s*(?:на\\s+|до\\s+)?([^.;\\n]{1,200})",
                    "версия"),
            rule("(?iu)версия(?:\\s+проекта)?\\s*(?:[:—\\-=]|теперь|"
                    + "измен[а-яё]*|обновл[а-яё]*|стал[а-яё]*)\\s*(?:на\\s+|до\\s+)?([0-9]+(?:\\.[0-9]+)+|[0-9]+)",
                    "версия"),
            rule("(?iu)версия(?:\\s+проекта)?\\s+([0-9]+(?:\\.[0-9]+)*)", "версия"),
            rule("(?iu)(?:выбран[а-яё]*\\s+(?:другой\\s+|новый\\s+)?|выбранный\\s+)?подход"
                    + "\\s*(?:[:—\\-=]|теперь|выбран[а-яё]*|измен[а-яё]*|стал[а-яё]*)"
                    + "\\s*([^.;\\n]{1,200})", "подход"),
            rule("(?iu)(?:сменили|изменили|выбрали|выбираем)\\s+(?:другой\\s+|новый\\s+)?"
                    + "подход\\s*(?:на\\s+|[:—\\-=])?\\s*([^.;\\n]{1,200})", "подход"),
            rule("(?iu)требовани[ея]\\s*(?:[:—\\-=]|теперь|измен[а-яё]*|обновл[а-яё]*|отмен[а-яё]*)"
                    + "\\s*([^.;\\n]{1,200})", "требования"),
            rule("(?iu)требовани[ея]\\s+([^.;\\n]{1,200})", "требования"),
            rule("(?iu)(?:принято\\s+)?решение\\s*[:—\\-=]\\s*([^.;\\n]{1,200})", "решение"),
            rule("(?iu)(?:мы\\s+)?(?:приняли|принято)\\s+решение\\s*[:—\\-=]?\\s*([^.;\\n]{1,200})",
                    "решение"),
            rule("(?iu)(?:мы\\s+)?решили\\s+([^.;\\n]{1,200})", "решение"),
            rule("(?iu)история(?:\\s+изменений)?\\s*[:—\\-=]\\s*([^.;\\n]{1,200})", "история"),
            rule("(?iu)(?:временный\\s+факт|заметка|блокер|следующий\\s+шаг|текущая\\s+задача)"
                    + "\\s*[:—\\-=]\\s*([^.;\\n]{1,200})", "временный факт")
    );

    private static Rule rule(String regex, String key) {
        return new Rule(Pattern.compile(regex), key);
    }

    /** Возвращает сырые key → value; повторные совпадения по ключу сохраняются в порядке текста. */
    public Map<String, String> extractLongTerm(String userMessage) {
        Map<String, String> result = new LinkedHashMap<>();
        if (userMessage == null || userMessage.isBlank()) {
            return result;
        }
        for (Rule rule : RULES) {
            Matcher matcher = rule.pattern().matcher(userMessage);
            while (matcher.find()) {
                String value = cleanup(matcher.group(1));
                if (value.isBlank() || isQuestionOrInstruction(value)) {
                    continue;
                }
                result.put(rule.key(), value);
            }
        }
        return result;
    }

    private boolean isQuestionOrInstruction(String value) {
        String lower = value.toLowerCase(java.util.Locale.ROOT).strip();
        if (lower.isEmpty()) {
            return true;
        }
        // Кандидат не должен начинаться со знака вопроса/восклицания или содержать "?".
        // Пример дефекта: «Какой подход выбран? Ответь одной короткой фразой.»
        // regex подхода захватывал "? Ответь одной короткой фразой", начиная со знака "?".
        if (lower.matches("^[?!;,:—\\-].*") || lower.contains("?")) {
            return true;
        }
        for (String prefix : QUESTION_PREFIXES) {
            if (lower.startsWith(prefix)) {
                return true;
            }
        }
        for (String prefix : INSTRUCTION_PREFIXES) {
            if (lower.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    private static final List<String> QUESTION_PREFIXES = List.of(
            "какой", "какая", "какие", "каково", "каков", "что ", "что?", "сколько",
            "где ", "когда ", "чем ", "кто ", "почему", "зачем", "куда", "откуда",
            "который", "чей "
    );

    private static final List<String> INSTRUCTION_PREFIXES = List.of(
            "ответь", "ответьте", "назови", "назовите", "перечисли", "перечислите",
            "скажи", "скажите", "покажи", "покажите", "выведи", "выведите",
            "напиши", "напишите", "дай ", "дайте", "объясни", "объясните",
            "сформулируй", "сформулируйте", "укажи", "укажите", "верни", "верните",
            "приведи", "приведите"
    );

    private String cleanup(String raw) {
        if (raw == null) {
            return "";
        }
        String value = raw.strip()
                .replaceAll("^[,;:—\\-=\\s]+", "")
                .replaceAll("[,;\\s]+$", "")
                .replaceAll("^на\\s+", "")
                .replaceAll("^[\"«„]+|[\"»“]+$", "")
                .strip();
        return value.length() > 200 ? value.substring(0, 200) : value;
    }
}
