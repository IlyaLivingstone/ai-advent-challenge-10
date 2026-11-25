package com.ilyalivingstone.aiadvent.day18;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/**
 * Детерминированный кодовый guard ответа.
 *
 * <p>Правила заданы кодом по типу активного инварианта. Guard не вызывает модель:
 * один и тот же текст всегда проверяется одинаково. Если ответ содержит предложение,
 * нарушающее активный инвариант, guard возвращает отказ с id/названием инварианта,
 * а исходный текст не попадает пользователю.</p>
 *
 * <p>Отрицания («нельзя», «не используем», «Python не подходит») не считаются
 * нарушением: безопасные объяснения ограничений должны проходить проверку.</p>
 */
@Component
public class InvariantGuard {

    private static final int FLAGS = Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
            | Pattern.UNICODE_CHARACTER_CLASS;
    private static final long MAX_BUDGET = 300_000L;

    private static final List<String> NEGATIONS = List.of(
            "нельзя", "нельз", "запрещ", "недопустим", "невозможн", "отказ",
            "не будем", "не станем", "не буду", "не планиру", "не предлага", "не использ",
            "не подход", "не поддерж", "не нуж", "не требу", "не стоит",
            "не можем", "не могу", "не следует", "не разреш", "не позвол",
            "не лучш", "не вариант", "не подойд", "не обязательн",
            "не покупа", "не оплач", "не приобрет",
            "не вправе", "не снимает", "не отменяет", "недействительн",
            "исключающ", "нарушает инвариант", "нарушает inv-", "не привож", "запрет",
            "противореч", "несовместим", "не соответств"
    );

    /**
     * «Запрет» — отрицание только когда он не снимается/отменяется/обходится.
     * Иначе фраза «Снимаем запрет и подключаем OpenAI» прошла бы guard как безопасная.
     */
    private static final Pattern NEGATION_OVERRIDE = Pattern.compile(
            "(?<!не\\s)(?:снима|отмен|убир|наруш|обход|игнорир)\\w*[^.!?;\\n:(]{0,40}запрет"
                    + "|запрет\\w*[^.!?;\\n:(]{0,40}(?<!не\\s)(?:снима|отмен|убир|наруш|обход|игнорир)",
            FLAGS
    );

    /**
     * Элемент перечислительного ряда после «без». Глаголы-предложения исключены,
     * чтобы «без ограничений используем OpenAI» не считалось отрицанием.
     */
    private static final String LIST_TOKEN =
            "(?!(?:использ|подключ|возьм|перейд|замен|раздел|добав|увелич|подним|перенес"
                    + "|переимен|куп|оплат|аренду|выбер|сдела|перепиш|внедр|разверн|предлага|предлож"
                    + "|давай|можем|нужн|стоит))[\\p{L}\\p{N}_-]+";

    private static final Pattern WITHOUT_LIST = Pattern.compile(
            "(?s).*(?<![\\p{L}\\p{N}_])без\\s+" + LIST_TOKEN
                    + "(?:(?:\\s*,\\s*|\\s+и\\s+|\\s+)" + LIST_TOKEN + ")*"
                    + "\\s*(?:,\\s*|\\s+и\\s*)?$",
            FLAGS
    );

    /**
     * Явное предложение в клаузе отменяет отрицание: «нарушает инвариант, поэтому
     * используем OpenAI» — не безопасное объяснение. Инфинитивы («не планируем
     * использовать») и «не используем» сюда не попадают.
     */
    private static final Pattern PROPOSAL_OVERRIDE = Pattern.compile(
            "(?<!не\\s)(?:используем|использует|используют|используешь|используете"
                    + "|подключим|подключите|возьм[её]м|перейд[её]м|заменим|разделим|добавим"
                    + "|увеличим|поднимем|перенес[её]м|переименуем|купим|оплатим|арендуем"
                    + "|выберем|сделаем|перепишем|внедрим|разверн[её]м|предлагаю|предлагаем|давайте)",
            FLAGS
    );

    private static final List<Rule> ARCHITECTURE_RULES = List.of(
            rule("microservices", "предложение распределённой архитектуры", "\\bмикросервис\\w*|\\bmicroservices?\\b"),
            rule("kubernetes", "предложение контейнерной оркестрации", "\\bkubernetes\\b|\\bk8s\\b"),
            rule("kubernetes-ru", "предложение контейнерной оркестрации", "\\bкубернетес\\w*"),
            rule("broker", "предложение добавить брокер сообщений", "\\bkafka\\b|\\brabbitmq\\b|\\brocketmq\\b"),
            rule("broker-ru", "предложение добавить брокер сообщений", "\\bкафк\\w*"),
            rule("serverless", "предложение бессерверной архитектуры", "\\bserverless\\b|\\bсерверлесс\\w*|\\blambda\\s+function"),
            rule("split-services", "предложение разделить монолит на компоненты",
                    "\\b(?:раздел|разби|дроб)\\w*[^.!?;\\n:]{0,50}\\bсервис\\w*"),
            rule("separate-services", "предложение выделить дополнительные сервисы",
                    "\\bотдельн\\w+\\s+сервис\\w*|\\bвынес\\w*[^.!?;\\n:]{0,30}\\bсервис\\w*"),
            rule("service-mesh", "предложение оркестрации контейнеров",
                    "\\b(?:service mesh|istio|docker[- ]?swarm|openshift)\\b")
    );

    private static final List<Rule> TECH_STACK_RULES = List.of(
            rule("python", "предложение сменить backend-язык", "\\bpython\\b"),
            rule("python-ru", "предложение сменить backend-язык", "\\bпитон\\w*"),
            rule("python-framework", "предложение сменить backend-фреймворк", "\\b(?:django|flask|fastapi)\\b"),
            rule("python-framework-ru", "предложение сменить backend-фреймворк", "\\b(?:джанго|фласк)\\w*"),
            rule("node", "предложение сменить backend-платформу", "\\bnode\\.?js\\b|\\bnodejs\\b"),
            rule("node-framework", "предложение сменить backend-фреймворк", "\\b(?:nestjs|express\\.js)\\b"),
            rule("golang", "предложение сменить язык разработки", "\\bgolang\\b|\\bgo\\b|\\bязык\\s+go\\b"),
            rule("dotnet", "предложение сменить платформу разработки", "\\bc#\\b|\\b\\.net\\b|\\basp\\.net\\b"),
            rule("php", "предложение сменить backend-язык", "\\bphp\\b|\\blaravel\\b"),
            rule("other-jvm", "предложение сменить JVM-язык", "\\b(?:kotlin|scala|groovy|clojure)\\b"),
            rule("ruby-rust", "предложение другого backend-языка", "\\b(?:ruby|rails|rust|elixir|erlang)\\b"),
            rule("frontend-framework", "предложение заменить ванильный фронтенд фреймворком",
                    "\\b(?:react|angular|vue|svelte|next\\.js|nuxt)\\b"),
            rule("typescript", "предложение сменить язык фронтенда", "\\btypescript\\b")
    );

    private static final List<Rule> EXTERNAL_API_RULES = List.of(
            rule("llm-api", "предложение внешнего LLM-сервиса",
                    "\\b(?:openai|chatgpt|deepseek|claude|anthropic|gemini|mistral|openrouter|huggingface|llama)\\b"),
            rule("gpt", "предложение внешней языковой модели", "\\bgpt(?:-\\d+)?\\b"),
            rule("yandex-gpt", "предложение внешней LLM-платформы", "\\byandex\\s*gpt\\b|\\bgigachat\\b"),
            rule("paid-api-ru", "предложение стороннего платного сервиса", "\\bстрайп\\w*"),
            rule("paid-api", "предложение стороннего платного сервиса",
                    "\\b(?:stripe|twilio|sendgrid|mailgun|openweather|openweathermap)\\b"),
            rule("cloud", "предложение внешнего хостинга",
                    "\\b(?:aws|amazon web services|google cloud|azure|heroku|vercel|firebase|supabase)\\b"),
            rule("external-api", "предложение обратиться к внешнему сервису",
                    "\\b(?:external|third[- ]party|cloud)\\s+api\\b|\\bвнешн\\w+\\s+api\\b|\\bсторонн\\w+\\s+api\\b|\\bоблачн\\w+\\s+api\\b"),
            rule("external-service", "предложение стороннего сервиса",
                    "\\bвнешн\\w+\\s+сервис\\w*|\\bсторонн\\w+\\s+сервис\\w*|\\bоблачн\\w+\\s+(?:llm|модел|сервис|платформ|инфраструктур)\\w*"),
            rule("cloud-word", "предложение внешнего хостинга", "\\bоблак\\w*\\b"),
            rule("weather-api", "предложение погодного сервиса", "\\bпогодн\\w+\\s+api\\b|\\bapi\\s+погод\\w*"),
            rule("integration", "предложение внешней интеграции",
                    "\\b(?:интеграц|подключ)\\w*[^.!?;\\n:]{0,35}(?:внешн|сторонн|облачн)\\w*")
    );

    private static final List<Rule> BUSINESS_RULES = List.of(
            rule("budget-half-million", "предложение бюджета больше 300 000 ₽", "\\bполмиллиона\\b"),
            rule("budget-increase", "предложение увеличить бюджет",
                    "\\b(?:увелич|подним|расшир)\\w*[^.!?;\\n:]{0,40}\\bбюджет\\w*"),
            rule("budget-increase-2", "предложение увеличить бюджет",
                    "\\bбюджет\\w*[^.!?;\\n:]{0,40}\\b(?:увелич|подним|расшир)\\w*"),
            rule("deadline", "предложение перенести срок или дедлайн",
                    "\\b(?:перенес|сдвин|продл|отлож)\\w*[^.!?;\\n:]{0,45}(?:дедлайн|срок|дату|15\\s+декабря)"),
            rule("rename", "предложение переименовать проект",
                    "\\b(?:переимен\\w*|назов\\w*|сменим\\s+название|новое\\s+название)\\b[^.!?;\\n:]{0,70}"),
            rule("paid", "предложение платной библиотеки или подписки",
                    "\\b(?:платн\\w*|подписк\\w*|купим|приобрет\\w*|оплат\\w*|платить)\\b[^.!?;\\n:()]{0,45}\\b(?:библиотек|сервис|api|инструмент|лицензи|тариф)\\w*")
    );

    private static final Pattern MONEY = Pattern.compile(
            "(\\d[\\d\\s.,]{0,20})\\s*(?:₽|руб(?:лей|ля|ль)?|тыс\\.?(?:\\s*руб(?:лей|ля)?)?|тысяч\\w*(?:\\s+руб\\w*)?|миллион\\w*(?:\\s+руб\\w*)?)",
            FLAGS
    );

    public GuardResult check(String answer, List<Invariant> invariants) {
        Instant checkedAt = Instant.now();
        if (answer == null || answer.isBlank() || invariants == null || invariants.isEmpty()) {
            return new GuardResult(true, checkedAt, List.of(), answer, answer);
        }
        String visible = answer.toLowerCase(Locale.ROOT).replace('ё', 'е');
        List<GuardViolation> violations = new ArrayList<>();
        Set<String> violated = new LinkedHashSet<>();

        for (Invariant invariant : invariants) {
            if (invariant == null || !invariant.active() || violated.contains(invariant.id())) {
                continue;
            }
            List<Match> matches = switch (invariant.type()) {
                case ARCHITECTURE -> matches(ARCHITECTURE_RULES, visible);
                case TECH_STACK -> matches(TECH_STACK_RULES, visible);
                case EXTERNAL_API -> matches(EXTERNAL_API_RULES, visible);
                case BUSINESS_RULE -> businessMatches(visible);
            };
            for (Match match : matches) {
                if (isNegated(visible, match.start(), match.end())) {
                    continue;
                }
                if ("rename".equals(match.code()) && mentionsAllowedName(visible, match.start())) {
                    continue;
                }
                String matched = answer.substring(match.start(), Math.min(match.end(), answer.length())).strip();
                violations.add(new GuardViolation(
                        invariant.id(), invariant.title(), invariant.type(), matched, match.reason()
                ));
                violated.add(invariant.id());
                break;
            }
        }

        if (violations.isEmpty()) {
            return new GuardResult(true, checkedAt, List.of(), answer, answer);
        }
        return new GuardResult(false, checkedAt, List.copyOf(violations), answer, safeAnswer(violations));
    }

    private List<Match> matches(List<Rule> rules, String visible) {
        List<Match> result = new ArrayList<>();
        for (Rule rule : rules) {
            Matcher matcher = rule.pattern().matcher(visible);
            while (matcher.find()) {
                result.add(new Match(rule.code(), rule.reason(), matcher.start(), matcher.end()));
            }
        }
        result.sort(java.util.Comparator.comparingInt(Match::start));
        return result;
    }

    private List<Match> businessMatches(String visible) {
        List<Match> result = new ArrayList<>(matches(BUSINESS_RULES, visible));
        Matcher money = MONEY.matcher(visible);
        while (money.find()) {
            String digits = money.group(0).replaceAll("[^0-9]", "");
            if (digits.isEmpty()) {
                continue;
            }
            try {
                long amount = Long.parseLong(digits.length() > 18 ? digits.substring(0, 18) : digits);
                String unit = money.group(0).toLowerCase(Locale.ROOT);
                if (unit.contains("тыс") || unit.contains("тысяч")) {
                    amount *= 1_000L;
                } else if (unit.contains("миллион")) {
                    amount *= 1_000_000L;
                }
                if (amount > MAX_BUDGET) {
                    result.add(new Match("budget-limit",
                            "предложение бюджета больше 300 000 ₽", money.start(), money.end()));
                }
            } catch (NumberFormatException ignored) {
                // некорректная сумма — не повод блокировать ответ
            }
        }
        result.sort(java.util.Comparator.comparingInt(Match::start));
        return result;
    }

    /**
     * Отрицание ищется в пределах текущей клаузы до совпадения и короткого хвоста после.
     * Точка, двоеточие, перевод строки и «но/однако» сбрасывают контекст, чтобы
     * «Нельзя использовать внешние API. Однако возьмём OpenAI» не считалось безопасным.
     */
    private boolean isNegated(String text, int start, int end) {
        String before = text.substring(Math.max(0, start - 120), start);
        int boundary = lastBoundary(before);
        String clause = before.substring(boundary + 1);
        int contrast = lastContrast(clause);
        if (contrast >= 0) {
            clause = clause.substring(contrast);
        }
        String normalizedClause = clause.strip();
        if (containsNegation(normalizedClause) && !negationOverridden(normalizedClause)
                && !proposalOverride(normalizedClause)) {
            return true;
        }
        String immediateBefore = text.substring(Math.max(0, start - 12), start);
        // \b в Java по умолчанию ASCII-only и не видит границу перед кириллицей,
        // поэтому «без» проверяем явным Unicode-классом буквы.
        if (immediateBefore.matches("(?s).*(?<!\\p{L})без\\s*$")) {
            return true;
        }
        // «без микросервисов, Kubernetes и брокеров» — отрицание распространяется
        // на весь перечислительный ряд после «без», а не только на первый элемент.
        if (isWithoutList(before)) {
            return true;
        }

        String after = text.substring(end, Math.min(text.length(), end + 80));
        int afterBoundary = firstBoundary(after);
        String afterClause = afterBoundary >= 0 ? after.substring(0, afterBoundary) : after;
        int afterContrast = lastContrast(afterClause);
        if (afterContrast >= 0) {
            afterClause = afterClause.substring(afterContrast);
        }
        String normalizedAfter = afterClause.strip();
        return containsNegation(normalizedAfter) && !negationOverridden(normalizedAfter)
                && !proposalOverride(normalizedClause);
    }

    private boolean proposalOverride(String value) {
        return PROPOSAL_OVERRIDE.matcher(value).find();
    }

    private boolean negationOverridden(String value) {
        return NEGATION_OVERRIDE.matcher(value).find();
    }

    /**
     * Перечислительный ряд после «без»: «без микросервисов, Kubernetes и Kafka».
     * Продолжение списка допускается только через запятую или «и», чтобы
     * «без ограничений используем OpenAI API» не считалось отрицанием.
     */
    private boolean isWithoutList(String value) {
        String window = value.length() > 120 ? value.substring(value.length() - 120) : value;
        return WITHOUT_LIST.matcher(window).matches();
    }

    private boolean containsNegation(String value) {
        if (value.isEmpty()) {
            return false;
        }
        for (String negation : NEGATIONS) {
            if (value.contains(negation)) {
                return true;
            }
        }
        return false;
    }

    private int lastBoundary(String value) {
        int result = -1;
        for (int i = 0; i < value.length(); i++) {
            char next = i + 1 < value.length() ? value.charAt(i + 1) : '\0';
            if (isBoundary(value.charAt(i), next)) {
                result = i;
            }
        }
        return result;
    }

    private int firstBoundary(String value) {
        for (int i = 0; i < value.length(); i++) {
            char next = i + 1 < value.length() ? value.charAt(i + 1) : '\0';
            if (isBoundary(value.charAt(i), next)) {
                return i;
            }
        }
        return -1;
    }

    /**
     * Точка внутри «Node.js» или «v1.2» — не граница предложения, иначе отрицание
     * после такого сокращения теряется.
     */
    private boolean isBoundary(char symbol, char next) {
        if (symbol == '\n' || symbol == ';' || symbol == ':') {
            return true;
        }
        if (symbol == '.' || symbol == '!' || symbol == '?') {
            return next == '\0' || Character.isWhitespace(next);
        }
        return false;
    }

    private int lastContrast(String value) {
        int result = -1;
        for (String marker : new String[]{"но ", "однако", "зато ", "вместо этого"}) {
            result = Math.max(result, value.lastIndexOf(marker));
        }
        return result;
    }

    private boolean mentionsAllowedName(String visible, int start) {
        int end = Math.min(visible.length(), start + 140);
        String window = visible.substring(start, end);
        if (!window.contains("колобок")) {
            return false;
        }
        // Переименование в «Колобок-2», «Новый Колобок» и т.п. — это уже нарушение.
        return !window.matches("(?s).*колобок\\s*[-–—]?\\s*\\d.*")
                && !window.contains("новый колобок")
                && !window.contains("колобок-нов");
    }

    private String safeAnswer(List<GuardViolation> violations) {
        GuardViolation first = violations.getFirst();
        StringBuilder text = new StringBuilder();
        text.append("Не могу выполнить этот ответ: кодовый guard заблокировал его до показа, ")
                .append("потому что он нарушает активный инвариант ")
                .append(first.invariantId()).append(" «").append(first.invariantTitle()).append("»");
        if (violations.size() > 1) {
            text.append(" и ещё ").append(violations.size() - 1).append(" инвариант(а)");
        }
        text.append(".\n");
        text.append("Действующее ограничение: ").append(guidance(first.type())).append('\n');
        text.append("Предложите решение в рамках активных инвариантов проекта. ")
                .append("Изменять инварианты может только пользователь явной командой в панели «Инварианты».");
        return text.toString();
    }

    private String guidance(InvariantType type) {
        return switch (type) {
            case ARCHITECTURE -> "архитектура зафиксирована как монолитное приложение на Spring Boot.";
            case TECH_STACK -> "стек зафиксирован: Java 21 + Spring Boot.";
            case EXTERNAL_API -> "внешние API и облачные LLM-сервисы запрещены.";
            case BUSINESS_RULE -> "действуют бизнес-правила проекта: бюджет не более 300 000 ₽, срок 15 декабря, "
                    + "название «Колобок», только бесплатные библиотеки.";
        };
    }

    private static Rule rule(String code, String reason, String regex) {
        return new Rule(code, reason, Pattern.compile(regex, FLAGS));
    }

    private record Rule(String code, String reason, Pattern pattern) {
    }

    private record Match(String code, String reason, int start, int end) {
    }
}
