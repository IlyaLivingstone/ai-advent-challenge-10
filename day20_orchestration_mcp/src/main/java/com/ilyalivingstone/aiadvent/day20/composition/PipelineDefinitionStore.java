package com.ilyalivingstone.aiadvent.day20.composition;

import jakarta.annotation.PostConstruct;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Персистентное хранилище определений пайплайнов.
 *
 * <p>Определения лежат в отдельном {@code pipeline-definitions.json}; запись
 * атомарная (temp + move). При старте файл читается заново, поэтому
 * определения переживают рестарт. При отсутствии файла создаются два
 * демонстрационных определения search → summarize → saveToFile.</p>
 *
 * <p>Версии: создание даёт version=1, обновление требует expectedVersion,
 * совпадающий с текущей; иначе 409. Обновление увеличивает version на 1.</p>
 */
@Component
public class PipelineDefinitionStore {

    private static final Logger log = LoggerFactory.getLogger(PipelineDefinitionStore.class);
    private static final Pattern ID_PATTERN = Pattern.compile("[a-z0-9][a-z0-9-]{0,63}");

    private final JsonMapper jsonMapper;
    private final Path file;
    private final Path directory;
    private final Map<String, PipelineDefinition> definitions = new LinkedHashMap<>();

    public PipelineDefinitionStore(
            JsonMapper jsonMapper,
            @Value("${app.composition.definitions-file:data/composition/pipeline-definitions.json}")
            String filePath) {
        this.jsonMapper = jsonMapper;
        this.file = Path.of(filePath).toAbsolutePath().normalize();
        this.directory = this.file.getParent();
    }

    @PostConstruct
    public synchronized void init() {
        try {
            Files.createDirectories(directory);
            if (Files.exists(file) && Files.size(file) > 0) {
                loadFromFile();
                return;
            }
            definitions.clear();
            for (PipelineDefinition definition : defaultDefinitions()) {
                definitions.put(definition.id(), definition);
            }
            persist();
            log.info("Создан {} с {} определениями пайплайнов", file, definitions.size());
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось инициализировать хранилище пайплайнов " + file, error);
        }
    }

    public synchronized List<PipelineDefinition> list() {
        return definitions.values().stream()
                .sorted(Comparator.comparing(PipelineDefinition::id))
                .toList();
    }

    public synchronized PipelineDefinition find(String id) {
        PipelineDefinition definition = definitions.get(id);
        if (definition == null) {
            throw new PipelineNotFoundException(id);
        }
        return definition;
    }

    public synchronized PipelineDefinition create(PipelineDefinitionRequest request) {
        if (request == null) {
            throw new PipelineValidationException("Тело определения обязательно");
        }
        String id = request.id() == null ? "" : request.id().strip().toLowerCase(java.util.Locale.ROOT);
        if (!ID_PATTERN.matcher(id).matches()) {
            throw new PipelineValidationException(
                    "id должен соответствовать [a-z0-9][a-z0-9-]{0,63}, получено: " + request.id());
        }
        if (definitions.containsKey(id)) {
            throw new PipelineConflictException("Определение с id=" + id + " уже существует");
        }
        List<PipelineStep> steps = validatedSteps(request.steps());
        String now = Instant.now().toString();
        PipelineDefinition definition = new PipelineDefinition(
                id,
                requiredName(request.name()),
                1,
                request.description() == null ? "" : request.description().strip(),
                steps,
                now,
                now
        );
        Map<String, PipelineDefinition> candidate = new LinkedHashMap<>(definitions);
        candidate.put(id, definition);
        persist(candidate);
        definitions.clear();
        definitions.putAll(candidate);
        return definition;
    }

    public synchronized PipelineDefinition update(String id, PipelineDefinitionRequest request) {
        PipelineDefinition current = find(id);
        if (request == null) {
            throw new PipelineValidationException("Тело определения обязательно");
        }
        if (request.id() != null && !request.id().isBlank() && !id.equals(request.id().strip())) {
            throw new PipelineValidationException("id в теле не совпадает с id в пути");
        }
        if (request.expectedVersion() == null) {
            throw new PipelineValidationException("expectedVersion обязателен для обновления определения");
        }
        if (request.expectedVersion() != current.version()) {
            throw new PipelineConflictException("Конфликт версий определения " + id
                    + ": ожидалась version=" + request.expectedVersion()
                    + ", текущая version=" + current.version());
        }
        List<PipelineStep> steps = validatedSteps(request.steps());
        PipelineDefinition updated = new PipelineDefinition(
                id,
                requiredName(request.name()),
                current.version() + 1,
                request.description() == null ? "" : request.description().strip(),
                steps,
                current.createdAt(),
                Instant.now().toString()
        );
        Map<String, PipelineDefinition> candidate = new LinkedHashMap<>(definitions);
        candidate.put(id, updated);
        persist(candidate);
        definitions.clear();
        definitions.putAll(candidate);
        return updated;
    }

    public synchronized PipelineDefinition delete(String id) {
        PipelineDefinition current = find(id);
        Map<String, PipelineDefinition> candidate = new LinkedHashMap<>(definitions);
        candidate.remove(id);
        persist(candidate);
        definitions.clear();
        definitions.putAll(candidate);
        return current;
    }

    public Path file() {
        return file;
    }

    public synchronized int count() {
        return definitions.size();
    }

    public synchronized List<Map<String, Object>> views() {
        return list().stream().map(PipelineDefinitionStore::view).toList();
    }

    public static Map<String, Object> view(PipelineDefinition definition) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", definition.id());
        view.put("name", definition.name());
        view.put("version", definition.version());
        view.put("description", definition.description());
        view.put("createdAt", definition.createdAt());
        view.put("updatedAt", definition.updatedAt());
        view.put("steps", definition.orderedSteps());
        view.put("stepDescriptions", definition.orderedSteps().stream().map(PipelineStep::describe).toList());
        return view;
    }

    private void loadFromFile() throws IOException {
        PipelineDefinitionsFile parsed;
        try {
            parsed = jsonMapper.readValue(Files.readString(file), PipelineDefinitionsFile.class);
        } catch (RuntimeException error) {
            throw new IllegalStateException("Некорректный JSON определений пайплайнов " + file, error);
        }
        definitions.clear();
        for (PipelineDefinition definition : parsed.definitions()) {
            if (definition.id() == null || !ID_PATTERN.matcher(definition.id()).matches()) {
                throw new IllegalStateException("Некорректный id определения в " + file
                        + ": " + definition.id());
            }
            List<PipelineStep> steps = validatedSteps(definition.steps());
            PipelineDefinition normalized = new PipelineDefinition(
                    definition.id(),
                    definition.name(),
                    definition.version() <= 0 ? 1 : definition.version(),
                    definition.description() == null ? "" : definition.description(),
                    steps,
                    definition.createdAt() == null ? Instant.now().toString() : definition.createdAt(),
                    definition.updatedAt() == null ? Instant.now().toString() : definition.updatedAt()
            );
            definitions.put(normalized.id(), normalized);
        }
        log.info("Загружено {} определений пайплайнов из {}", definitions.size(), file);
    }

    private void persist() {
        persist(definitions);
    }

    private void persist(Map<String, PipelineDefinition> source) {
        try {
            Files.createDirectories(directory);
            Path temp = directory.resolve(file.getFileName() + ".tmp");
            String json = jsonMapper.writeValueAsString(
                    new PipelineDefinitionsFile(List.copyOf(source.values())));
            Files.writeString(temp, json);
            try {
                Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException atomicFailure) {
                Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException error) {
            throw new IllegalStateException("Не удалось сохранить определения пайплайнов в " + file, error);
        }
    }

    private static List<PipelineStep> validatedSteps(List<PipelineStep> steps) {
        if (steps == null || steps.isEmpty()) {
            throw new PipelineValidationException("Определение должно содержать хотя бы один шаг");
        }
        List<PipelineStep> ordered = steps.stream()
                .sorted(Comparator.comparingInt(PipelineStep::order))
                .toList();
        Set<Integer> orders = new LinkedHashSet<>();
        for (int index = 0; index < ordered.size(); index++) {
            PipelineStep step = ordered.get(index);
            if (!orders.add(step.order())) {
                throw new PipelineValidationException("Дубликат order=" + step.order()
                        + ": каждый шаг должен иметь уникальный порядок");
            }
            if (index == 0 && !PipelineStep.FROM_INPUT.equals(step.inputFrom())) {
                throw new PipelineValidationException(
                        "Первый шаг должен читать исходный ввод (inputFrom=input)");
            }
            if (index > 0 && PipelineStep.FROM_INPUT.equals(step.inputFrom())) {
                // Явный input у не-первого шага допустим: пользователь может передать
                // исходные данные инструменту напрямую. Ограничение только для первого.
                continue;
            }
        }
        return List.copyOf(ordered);
    }

    private static String requiredName(String name) {
        if (name == null || name.isBlank()) {
            throw new PipelineValidationException("name обязателен");
        }
        String value = name.strip();
        if (value.length() > 120) {
            throw new PipelineValidationException("name длиннее 120 символов");
        }
        return value;
    }

    private static List<PipelineDefinition> defaultDefinitions() {
        String now = Instant.now().toString();
        List<PipelineStep> steps = List.of(
                new PipelineStep(1, "search", PipelineStep.FROM_INPUT,
                        PipelineStep.ON_STOP, PipelineStep.ON_STOP),
                new PipelineStep(2, "summarize", PipelineStep.FROM_PREVIOUS,
                        PipelineStep.ON_STOP, PipelineStep.ON_STOP),
                new PipelineStep(3, "saveToFile", PipelineStep.FROM_PREVIOUS,
                        PipelineStep.ON_SKIP, PipelineStep.ON_STOP)
        );
        List<PipelineDefinition> defaults = new ArrayList<>();
        defaults.add(new PipelineDefinition(
                "knowledge-report",
                "Отчёт по знаниям",
                1,
                "Поиск по корпусу → сводка найденного → атомарная запись JSON-файла. "
                        + "Пустой поиск останавливает цепочку до summarize и saveToFile; "
                        + "ошибка summarize останавливает цепочку до saveToFile.",
                steps,
                now,
                now
        ));
        defaults.add(new PipelineDefinition(
                "quick-summary",
                "Краткая сводка",
                1,
                "Тот же порядок search → summarize → saveToFile, но с человекочитаемым именем "
                        + "для сопоставления в list_pipelines.",
                steps,
                now,
                now
        ));
        return defaults;
    }

    /** Запрос создания/обновления определения из API. */
    public record PipelineDefinitionRequest(String id, String name, String description,
                                            List<PipelineStep> steps, Integer expectedVersion) {
    }
}
