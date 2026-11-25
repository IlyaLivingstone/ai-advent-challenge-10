package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Random;
import org.springframework.stereotype.Service;

/**
 * Детерминированный, но меняющийся во времени mock-источник данных.
 *
 * <p>Это тот самый «внешний API», который модель получает через MCP-инструмент
 * {@code get_periodic_data}. Значения зависят от минутного окна и taskId:
 * повторный запрос с тем же {@code at} возвращает тот же снимок, а следующее
 * окно — новые показания. Это позволяет тестам проверять детерминизм и
 * одновременно демонстрировать накопление разных запусков.</p>
 */
@Service
public class PeriodicDataService {

    public static final String SOURCE = "mock-sensor-station-7";

    public PeriodicDataPoint sample(Instant at, String taskId) {
        Instant observedAt = (at == null ? Instant.now() : at).truncatedTo(ChronoUnit.MINUTES);
        long minute = observedAt.getEpochSecond() / 60;
        long seed = minute * 0x9E3779B97F4A7C15L
                ^ (taskId == null ? 0x5DEECE66DL : taskId.hashCode() * 0x2545F4914F6CDD1DL);
        Random random = new Random(seed);
        double temperature = round1(-6.0 + random.nextDouble() * 38.0);
        int humidity = 25 + random.nextInt(65);
        int pressure = 735 + random.nextInt(45);
        int co2 = 380 + random.nextInt(900);
        double wind = round1(random.nextDouble() * 40.0);
        int battery = 8 + random.nextInt(93);
        boolean anomaly = temperature > 29.0 || temperature < -2.0 || co2 > 1100 || battery < 12;
        String state = anomaly ? (co2 > 1200 || battery < 9 ? "ALERT" : "WARNING") : "NORMAL";
        String note = anomaly
                ? "Отклонение от нормы: проверь датчик и условия среды"
                : "Показания в пределах нормы";

        Map<String, Object> thresholds = new LinkedHashMap<>();
        thresholds.put("temperatureC", Map.of("min", -2.0, "max", 29.0));
        thresholds.put("co2Ppm", Map.of("max", 1100));
        thresholds.put("batteryPct", Map.of("min", 12));

        return new PeriodicDataPoint(
                SOURCE,
                taskId == null ? "" : taskId,
                observedAt,
                minute,
                temperature,
                humidity,
                pressure,
                co2,
                wind,
                battery,
                state,
                anomaly,
                note,
                thresholds
        );
    }

    private static double round1(double value) {
        return Math.round(value * 10.0) / 10.0;
    }
}
