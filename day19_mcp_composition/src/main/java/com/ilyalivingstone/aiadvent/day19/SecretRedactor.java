package com.ilyalivingstone.aiadvent.day19;

import java.lang.reflect.Array;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Маскирование секретов в теле запроса к модели и в служебных логах.
 * Работает и по имени поля (api_key, authorization, token, ...), и по
 * характерным значениям (sk-..., Bearer ..., key=...). Обычный текст,
 * включая содержимое сообщений и JSON-схемы инструментов, не меняется.
 */
public final class SecretRedactor {

    public static final String MASK = "***REDACTED***";

    private static final Set<String> SECRET_KEYS = Set.of(
            "apikey", "xapikey", "authorization", "auth", "token", "accesstoken", "refreshtoken",
            "secret", "clientsecret", "apisecret", "password", "passwd", "pwd", "cookie",
            "credentials", "credential", "privatekey", "sessionkey", "bearer"
    );

    private static final Pattern SK_PATTERN = Pattern.compile("\\bsk-[A-Za-z0-9_\\-]{6,}");
    private static final Pattern GOOGLE_KEY_PATTERN = Pattern.compile("\\bAIza[0-9A-Za-z_\\-]{20,}");
    private static final Pattern BEARER_PATTERN = Pattern.compile(
            "(?i)\\b(bearer)\\s+[A-Za-z0-9._~+/=\\-]{6,}");
    private static final Pattern ASSIGNMENT_PATTERN = Pattern.compile(
            "(?i)\\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)"
                    + "(\\s*[:=]\\s*[\"']?)[A-Za-z0-9._~+/=\\-]{6,}");
    private static final Pattern URL_CREDENTIALS_PATTERN = Pattern.compile(
            "(://)([^/@:\\s]+):([^/@\\s]+)@");

    private SecretRedactor() {
    }

    public static boolean isSecretKey(String key) {
        if (key == null) {
            return false;
        }
        String normalized = normalizeKey(key);
        if (SECRET_KEYS.contains(normalized)) {
            return true;
        }
        return normalized.endsWith("apikey") || normalized.endsWith("clientsecret")
                || normalized.endsWith("password") || normalized.endsWith("privatekey");
    }

    public static String redactText(String text) {
        if (text == null || text.isEmpty()) {
            return text;
        }
        String result = SK_PATTERN.matcher(text).replaceAll("sk-" + MASK);
        result = GOOGLE_KEY_PATTERN.matcher(result).replaceAll(MASK);
        result = BEARER_PATTERN.matcher(result).replaceAll("$1 " + MASK);
        result = ASSIGNMENT_PATTERN.matcher(result).replaceAll("$1$2" + MASK);
        result = URL_CREDENTIALS_PATTERN.matcher(result).replaceAll("$1" + MASK + ":" + MASK + "@");
        return result;
    }

    @SuppressWarnings("unchecked")
    public static Object redact(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> copy = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                String key = String.valueOf(entry.getKey());
                copy.put(key, isSecretKey(key) ? MASK : redact(entry.getValue()));
            }
            return copy;
        }
        if (value instanceof List<?> list) {
            List<Object> copy = new ArrayList<>(list.size());
            for (Object item : list) {
                copy.add(redact(item));
            }
            return copy;
        }
        if (value.getClass().isArray()) {
            int length = Array.getLength(value);
            List<Object> copy = new ArrayList<>(length);
            for (int index = 0; index < length; index++) {
                copy.add(redact(Array.get(value, index)));
            }
            return copy;
        }
        if (value instanceof CharSequence text) {
            return redactText(text.toString());
        }
        return value;
    }

    /**
     * Возвращает true, если при маскировании были затронуты данные.
     * Используется в статусе лога запросов как признак redaction.
     */
    public static boolean containsSecrets(Object value) {
        if (value == null) {
            return false;
        }
        if (value instanceof Map<?, ?> map) {
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                if (isSecretKey(String.valueOf(entry.getKey())) || containsSecrets(entry.getValue())) {
                    return true;
                }
            }
            return false;
        }
        if (value instanceof List<?> list) {
            return list.stream().anyMatch(SecretRedactor::containsSecrets);
        }
        if (value.getClass().isArray()) {
            int length = Array.getLength(value);
            for (int index = 0; index < length; index++) {
                if (containsSecrets(Array.get(value, index))) {
                    return true;
                }
            }
            return false;
        }
        if (value instanceof CharSequence text) {
            String raw = text.toString();
            return SK_PATTERN.matcher(raw).find()
                    || GOOGLE_KEY_PATTERN.matcher(raw).find()
                    || BEARER_PATTERN.matcher(raw).find()
                    || ASSIGNMENT_PATTERN.matcher(raw).find()
                    || URL_CREDENTIALS_PATTERN.matcher(raw).find();
        }
        return false;
    }

    /** Маскирует query-параметры и учетные данные в URL, оставляя схему и хост. */
    public static String redactUrl(String url) {
        if (url == null || url.isBlank()) {
            return url;
        }
        String result = URL_CREDENTIALS_PATTERN.matcher(url).replaceAll("$1" + MASK + ":" + MASK + "@");
        Matcher parameters = Pattern.compile("(?i)([?&](?:api[_-]?key|token|secret|password)=)([^&]+)")
                .matcher(result);
        return parameters.replaceAll("$1" + MASK);
    }

    private static String normalizeKey(String key) {
        return key.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
    }
}
