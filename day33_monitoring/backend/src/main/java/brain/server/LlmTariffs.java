package brain.server;

import java.util.HashMap;
import java.util.Map;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/** One pricing snapshot is shared by reservations and measured-attempt telemetry. */
@Component
final class LlmTariffs {
    private final String automatic;
    private final Map<String, MonitoringRecorder.Tariff> tariffs;

    LlmTariffs(Environment env) {
        String primary = env.getProperty("BRAIN_DEEPSEEK_MODEL", "deepseek-chat");
        String simple = env.getProperty("BRAIN_DEEPSEEK_SIMPLE_MODEL", "");
        Map<String, MonitoringRecorder.Tariff> configured = new HashMap<>(2);
        var standard = parse(env, primary, "BRAIN_LLM_");
        automatic = DeepSeekBalance.OFFICIAL.contains(env.getProperty("BRAIN_DEEPSEEK_BASE_URL", ""))
                && java.util.stream.Stream.of("TARIFF_VERSION", "INPUT_HIT_USD_PER_MTOK", "INPUT_MISS_USD_PER_MTOK", "OUTPUT_USD_PER_MTOK")
                    .allMatch(key -> env.getProperty("BRAIN_LLM_" + key, "").isEmpty()) ? primary : null;
        if (standard != null) configured.put(primary, standard);
        if (!simple.isBlank()) {
            var reduced = parse(env, simple, "BRAIN_LLM_SIMPLE_");
            if (simple.equals(primary) || reduced == null) {
                throw new IllegalArgumentException("BRAIN_DEEPSEEK_SIMPLE_MODEL requires a distinct model and valid BRAIN_LLM_SIMPLE_* tariff");
            }
            configured.put(simple, reduced);
        }
        tariffs = Map.copyOf(configured);
    }

    MonitoringRecorder.Tariff get(String model, java.time.Instant start, java.time.Instant end) {
        return model.equals(automatic) ? MonitoringRecorder.Tariff.provider(model, start, end) : tariffs.get(model);
    }

    private static MonitoringRecorder.Tariff parse(Environment env, String model, String prefix) {
        if (!model.matches("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}")) return null;
        return MonitoringRecorder.Tariff.parse(model, env.getProperty(prefix + "TARIFF_VERSION", ""),
                env.getProperty(prefix + "INPUT_HIT_USD_PER_MTOK", ""),
                env.getProperty(prefix + "INPUT_MISS_USD_PER_MTOK", ""),
                env.getProperty(prefix + "OUTPUT_USD_PER_MTOK", ""));
    }

}
