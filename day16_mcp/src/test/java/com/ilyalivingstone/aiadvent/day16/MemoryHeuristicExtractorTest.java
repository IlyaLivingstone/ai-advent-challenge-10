package com.ilyalivingstone.aiadvent.day16;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

class MemoryHeuristicExtractorTest {

    private final MemoryHeuristicExtractor extractor = new MemoryHeuristicExtractor();

    @Test
    void extractsExplicitAndNaturalChangesAsRawKeys() {
        Map<String, String> facts = extractor.extractLongTerm(
                "Срок проекта сдвинулся на 20 декабря. Статус: согласован. "
                        + "Решение: используем Spring Boot. Временный факт: нужен доступ к стенду."
        );

        assertThat(facts).containsEntry("срок", "20 декабря")
                .containsEntry("статус", "согласован")
                .containsEntry("решение", "используем Spring Boot")
                .containsEntry("временный факт", "нужен доступ к стенду");
    }

    @Test
    void extractsRequirementCancellationAndApproach() {
        Map<String, String> facts = extractor.extractLongTerm(
                "Требование внешние библиотеки отменено. Выбранный подход: сначала код, потом тесты."
        );

        assertThat(facts).containsKey("требования")
                .containsEntry("подход", "сначала код, потом тесты");
    }

    @Test
    void extractsScenarioStyleChanges() {
        Map<String, String> facts = extractor.extractLongTerm(
                "Срок проекта сдвинут на 20 декабря. Требование использовать только Java отменено. "
                        + "Выбран другой подход: сначала тесты. Статус проекта изменён на «в проверке». "
                        + "Версия обновлена до 2.0."
        );

        assertThat(facts).containsEntry("срок", "20 декабря")
                .containsEntry("подход", "сначала тесты")
                .containsEntry("статус", "в проверке")
                .containsEntry("версия", "2.0");
        assertThat(facts.get("требования")).contains("отменено");
    }

    @Test
    void extractsNaturalDecisionsAndApproachChanges() {
        Map<String, String> facts = extractor.extractLongTerm(
                "Мы решили использовать Java. Сменили подход на сначала тесты.");

        assertThat(facts).containsEntry("решение", "использовать Java")
                .containsEntry("подход", "сначала тесты");
    }

    @Test
    void rejectsQuestionAndInstructionTailAsApproachValue() {
        assertThat(extractor.extractLongTerm("Какой подход выбран? Ответь одной короткой фразой."))
                .doesNotContainKey("подход");
        assertThat(extractor.extractLongTerm("Какой статус и какая версия проекта сейчас?"))
                .isEmpty();
        assertThat(extractor.extractLongTerm("Подход: модульное ядро."))
                .containsEntry("подход", "модульное ядро");
    }

    @Test
    void ignoresMessagesWithoutExplicitFacts() {
        assertThat(extractor.extractLongTerm("Привет! Как дела?")).isEmpty();
        assertThat(extractor.extractLongTerm("Срок теперь какой? Какие теперь требования?")).isEmpty();
        assertThat(extractor.extractLongTerm(null)).isEmpty();
    }
}
