package com.ilyalivingstone.aiadvent.day16;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * Реестр типизированных правил памяти. Код, а не модель, приводит извлечённый ключ
 * к каноническому виду и выбирает {@link MemoryPolicy}. За счёт этого «срок»,
 * «дедлайн» и «project.deadline» — одна и та же REPLACE-запись, а не три значения
 * рядом в активном prompt-блоке.
 */
@Component
public class MemoryRuleRegistry {

    private static final String DECISIONS = "project.decisions";
    private static final String HISTORY = "project.history";
    private static final String NOTE = "project.note";

    private final List<MemoryRule> rules;
    private final Map<String, MemoryRule> byCanonicalKey = new LinkedHashMap<>();
    private final Map<String, MemoryRule> byAlias = new LinkedHashMap<>();

    public MemoryRuleRegistry() {
        this(defaultRules());
    }

    public MemoryRuleRegistry(List<MemoryRule> rules) {
        if (rules == null || rules.isEmpty()) {
            throw new IllegalArgumentException("Реестр правил памяти не может быть пустым");
        }
        List<MemoryRule> ordered = new ArrayList<>(rules);
        ordered.sort(Comparator.comparing(MemoryRule::canonicalKey));
        this.rules = List.copyOf(ordered);
        for (MemoryRule rule : this.rules) {
            byCanonicalKey.put(normalizeKey(rule.canonicalKey()), rule);
            byAlias.put(normalizeKey(rule.canonicalKey()), rule);
            for (String alias : rule.aliases()) {
                byAlias.put(normalizeKey(alias), rule);
            }
        }
    }

    public List<MemoryRule> rules() {
        return rules;
    }

    public Map<String, MemoryRule> rulesByCanonicalKey() {
        return Map.copyOf(byCanonicalKey);
    }

    public MemoryRule byCanonicalKey(String canonicalKey) {
        if (canonicalKey == null || canonicalKey.isBlank()) {
            return null;
        }
        return byCanonicalKey.get(normalizeKey(canonicalKey));
    }

    /**
     * Приводит произвольный ключ (от модели, из старого файла или API) к правилу.
     * Если ключ неизвестен, возвращается синтетическое REPLACE-правило с
     * нормализованным ключом: неизвестные устойчивые факты тоже не должны
     * дублироваться старой и новой записью.
     */
    public MemoryRule resolve(String rawKey) {
        String normalized = normalizeKey(rawKey);
        if (normalized.isEmpty()) {
            return new MemoryRule("memory.unknown", MemoryPolicy.REPLACE, "Без ключа",
                    "Ключ не указан; запись отклоняется", List.of());
        }
        MemoryRule exact = byAlias.get(normalized);
        if (exact != null) {
            return exact;
        }
        MemoryRule prefix = byPrefix(normalized);
        if (prefix != null) {
            return prefix;
        }

        // Модель присылает вольные ключи: «требование проекта», «архитектурный подход»,
        // «project.decision», «project.change». Снимаем типовые модификаторы и ищем
        // самый длинный alias по сегментам, чтобы такой ключ не создал второй факт
        // рядом с каноническим.
        String stripped = stripModifiers(normalized);
        if (!stripped.equals(normalized) && !stripped.isEmpty()) {
            MemoryRule strippedExact = byAlias.get(stripped);
            if (strippedExact != null) {
                return strippedExact;
            }
            MemoryRule strippedPrefix = byPrefix(stripped);
            if (strippedPrefix != null) {
                return strippedPrefix;
            }
        }
        MemoryRule bySegments = bySegments(segments(stripped));
        if (bySegments == null && !stripped.equals(normalized)) {
            bySegments = bySegments(segments(normalized));
        }
        if (bySegments != null) {
            return bySegments;
        }

        MemoryPolicy policy = inferPolicy(normalized);
        String canonical = policy == MemoryPolicy.DELETE_ON_DONE
                ? tempCanonical(stripped.isEmpty() ? normalized : stripped)
                : stripped.isEmpty() ? normalized : stripped;
        return new MemoryRule(canonical, policy, canonical, "Ключ не описан явно; правило выведено кодом",
                List.of(normalized));
    }

    public String canonicalKey(String rawKey) {
        return resolve(rawKey).canonicalKey();
    }

    public MemoryPolicy policyFor(String rawKey) {
        return resolve(rawKey).policy();
    }

    private MemoryRule byPrefix(String normalized) {
        MemoryRule best = null;
        int bestLength = -1;
        for (Map.Entry<String, MemoryRule> entry : byCanonicalKey.entrySet()) {
            String canonical = entry.getKey();
            if (normalized.startsWith(canonical + ".") && canonical.length() > bestLength) {
                best = entry.getValue();
                bestLength = canonical.length();
            }
        }
        return best;
    }

    /**
     * Ищет alias, сегменты которого идут подряд в нормализованном ключе.
     * Приоритет: alias, который заканчивается на последнем сегменте ключа
     * (имя поля обычно стоит в конце: «проект срок» → срок), затем больше
     * сегментов, затем длина alias. Это ловит вольные ключи модели:
     * «требование.проекта», «архитектурный.подход», «project.decision»,
     * «project.change», «проект срок».
     */
    private MemoryRule bySegments(List<String> keySegments) {
        if (keySegments.isEmpty()) {
            return null;
        }
        MemoryRule best = null;
        boolean bestAtEnd = false;
        int bestSegments = -1;
        int bestChars = -1;
        for (Map.Entry<String, MemoryRule> entry : byAlias.entrySet()) {
            List<String> aliasSegments = segments(entry.getKey());
            if (aliasSegments.isEmpty() || aliasSegments.size() > keySegments.size()) {
                continue;
            }
            int start = sequenceStart(keySegments, aliasSegments);
            if (start < 0) {
                continue;
            }
            boolean atEnd = start + aliasSegments.size() == keySegments.size();
            int chars = entry.getKey().length();
            boolean better = (atEnd && !bestAtEnd)
                    || (atEnd == bestAtEnd && aliasSegments.size() > bestSegments)
                    || (atEnd == bestAtEnd && aliasSegments.size() == bestSegments && chars > bestChars);
            if (better) {
                best = entry.getValue();
                bestAtEnd = atEnd;
                bestSegments = aliasSegments.size();
                bestChars = chars;
            }
        }
        return best;
    }

    private static int sequenceStart(List<String> key, List<String> alias) {
        for (int start = 0; start + alias.size() <= key.size(); start++) {
            boolean matches = true;
            for (int offset = 0; offset < alias.size(); offset++) {
                if (!key.get(start + offset).equals(alias.get(offset))) {
                    matches = false;
                    break;
                }
            }
            if (matches) {
                return start;
            }
        }
        return -1;
    }

    private static List<String> segments(String normalized) {
        if (normalized == null || normalized.isBlank()) {
            return List.of();
        }
        return List.of(normalized.split("\\."));
    }

    /**
     * Снимает типовые модификаторы, которыми модель уточняет ключ:
     * «требование проекта», «архитектурный подход», «новый срок», «текущий статус».
     */
    private static String stripModifiers(String normalized) {
        List<String> tokens = new ArrayList<>(segments(normalized));
        tokens.removeIf(MemoryRuleRegistry::isModifier);
        return String.join(".", tokens);
    }

    private static boolean isModifier(String token) {
        if (token.equals("проекта")) {
            return true;
        }
        for (String stem : MODIFIER_STEMS) {
            if (token.startsWith(stem)) {
                return true;
            }
        }
        return token.matches("нов(ый|ая|ое|ые|ого|ой|ом|ым|ых|ыми)");
    }

    private static final List<String> MODIFIER_STEMS = List.of(
            "проектн", "архитектурн", "выбранн", "текущ", "основн",
            "изменяем", "измененн", "финальн", "актуальн", "действующ", "итогов"
    );

    private MemoryPolicy inferPolicy(String normalized) {
        if (containsAny(normalized, "решен", "decision")) {
            return MemoryPolicy.APPEND;
        }
        if (containsAny(normalized, "истори", "history", "change", "changes", "изменени")) {
            return MemoryPolicy.APPEND;
        }
        if (normalized.startsWith("task.") || normalized.startsWith("temp.")
                || normalized.startsWith("temporary.")) {
            return MemoryPolicy.DELETE_ON_DONE;
        }
        if (containsAny(normalized, "текущ", "времен", "temp", "next", "следующ",
                "блокер", "blocker", "заметк", "note")) {
            return MemoryPolicy.DELETE_ON_DONE;
        }
        return MemoryPolicy.REPLACE;
    }

    private String tempCanonical(String normalized) {
        if (normalized.startsWith("task.") || normalized.startsWith("temp.")
                || normalized.startsWith("temporary.")) {
            return normalized;
        }
        return "temp." + normalized;
    }

    private static boolean containsAny(String text, String... parts) {
        for (String part : parts) {
            if (text.contains(part)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Нормализация ключа: регистр, «ё», пробелы/подчёркивания/дефисы → точки,
     * повторяющиеся точки схлопываются. Нужна стабильная канонизация для миграции,
     * автоизвлечения и явного API.
     */
    public static String normalizeKey(String rawKey) {
        if (rawKey == null) {
            return "";
        }
        String text = rawKey.strip().toLowerCase(Locale.ROOT).replace('ё', 'е')
                .replaceAll("[\\s_\\-—/\\\\]+", ".")
                .replaceAll("[^a-zа-я0-9.]+", ".")
                .replaceAll("\\.{2,}", ".")
                .replaceAll("^\\.+|\\.+$", "");
        return text;
    }

    private static List<MemoryRule> defaultRules() {
        List<MemoryRule> result = new ArrayList<>();
        result.add(new MemoryRule("project.name", MemoryPolicy.REPLACE, "Название проекта",
                "Название проекта; одно актуальное значение",
                List.of("name", "название", "имя проекта")));
        result.add(new MemoryRule("project.deadline", MemoryPolicy.REPLACE, "Срок проекта",
                "Дедлайн; при изменении заменяет прежний срок и не остаётся рядом с ним",
                List.of("deadline", "срок", "срок проекта", "дедлайн", "дата сдачи",
                        "дата завершения", "дата релиза")));
        result.add(new MemoryRule("project.status", MemoryPolicy.REPLACE, "Статус проекта",
                "Текущий статус; предыдущий статус деактивируется",
                List.of("status", "статус", "статус проекта", "состояние", "состояние проекта")));
        result.add(new MemoryRule("project.version", MemoryPolicy.REPLACE, "Версия проекта",
                "Версия/релиз; актуальна только последняя",
                List.of("version", "версия", "версия проекта", "релиз", "release")));
        result.add(new MemoryRule("project.approach", MemoryPolicy.REPLACE, "Выбранный подход",
                "Выбранный подход; смена подхода заменяет прежний",
                List.of("approach", "подход", "выбранный подход", "стратегия", "решение о подходе",
                        "architecture", "архитектура")));
        result.add(new MemoryRule("project.requirements", MemoryPolicy.REPLACE, "Требования",
                "Изменяемые требования; актуальный набор заменяет прежний",
                List.of("requirements", "требование", "требования", "изменяемые требования",
                        "ограничения задачи")));
        result.add(new MemoryRule("project.budget", MemoryPolicy.REPLACE, "Бюджет",
                "Бюджет проекта; актуальное значение",
                List.of("budget", "бюджет", "стоимость")));
        result.add(new MemoryRule("project.stack", MemoryPolicy.REPLACE, "Технологический стек",
                "Стек проекта; актуальное значение", List.of("stack", "стек", "технологии")));
        result.add(new MemoryRule("project.restriction", MemoryPolicy.REPLACE, "Ограничения",
                "Устойчивое ограничение проекта", List.of("restriction", "ограничение", "ограничения")));
        result.add(new MemoryRule("project.team", MemoryPolicy.REPLACE, "Команда",
                "Состав команды", List.of("team", "команда")));
        result.add(new MemoryRule("project.platform", MemoryPolicy.REPLACE, "Платформа",
                "Платформа проекта", List.of("platform", "платформа")));
        result.add(new MemoryRule(DECISIONS, MemoryPolicy.APPEND, "Принятые решения",
                "Решения накапливаются; одинаковые значения не дублируются",
                List.of("decisions", "decision", "решение", "решения", "принятые решения")));
        result.add(new MemoryRule(HISTORY, MemoryPolicy.APPEND, "История изменений",
                "История изменений накапливается без дублей",
                List.of("history", "история", "история изменений", "изменение", "изменения",
                        "change", "changes")));
        result.add(new MemoryRule("user.name", MemoryPolicy.REPLACE, "Имя пользователя",
                "Как обращаться к пользователю", List.of("имя", "меня зовут", "user name")));
        result.add(new MemoryRule("user.role", MemoryPolicy.REPLACE, "Роль пользователя",
                "Роль пользователя", List.of("роль", "role")));
        result.add(new MemoryRule("task.current", MemoryPolicy.DELETE_ON_DONE, "Текущая задача",
                "Временный факт текущей задачи; удаляется при done",
                List.of("current task", "текущая задача", "задача текущая")));
        result.add(new MemoryRule("task.nextStep", MemoryPolicy.DELETE_ON_DONE, "Следующий шаг",
                "Временный следующий шаг; удаляется при done",
                List.of("next step", "следующий шаг", "next")));
        result.add(new MemoryRule("task.blocker", MemoryPolicy.DELETE_ON_DONE, "Блокер",
                "Временный блокер; удаляется при done",
                List.of("blocker", "блокер", "препятствие")));
        result.add(new MemoryRule(NOTE, MemoryPolicy.DELETE_ON_DONE, "Временная заметка",
                "Временная заметка; удаляется при done",
                List.of("note", "заметка", "временная заметка", "временный факт", "temp", "temporary")));
        return result;
    }
}
