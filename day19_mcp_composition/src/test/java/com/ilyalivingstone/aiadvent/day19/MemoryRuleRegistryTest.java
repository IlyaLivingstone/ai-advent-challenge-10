package com.ilyalivingstone.aiadvent.day19;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class MemoryRuleRegistryTest {

    private final MemoryRuleRegistry registry = new MemoryRuleRegistry();

    @Test
    void replacesTypedMutableFactsInsteadOfAppending() {
        assertThat(registry.resolve("срок").canonicalKey()).isEqualTo("project.deadline");
        assertThat(registry.resolve("дедлайн").policy()).isEqualTo(MemoryPolicy.REPLACE);
        assertThat(registry.resolve("статус").canonicalKey()).isEqualTo("project.status");
        assertThat(registry.resolve("версия").canonicalKey()).isEqualTo("project.version");
        assertThat(registry.resolve("выбранный подход").canonicalKey()).isEqualTo("project.approach");
        assertThat(registry.resolve("требование").canonicalKey()).isEqualTo("project.requirements");
        assertThat(registry.resolve("project.deadline.date").canonicalKey()).isEqualTo("project.deadline");
    }

    @Test
    void appendRulesCoverDecisionsAndHistory() {
        assertThat(registry.resolve("решение").canonicalKey()).isEqualTo("project.decisions");
        assertThat(registry.resolve("решение").policy()).isEqualTo(MemoryPolicy.APPEND);
        assertThat(registry.resolve("история изменений").canonicalKey()).isEqualTo("project.history");
        assertThat(registry.resolve("history").policy()).isEqualTo(MemoryPolicy.APPEND);
    }

    @Test
    void naturalLlmKeysCollapseToCanonicalRules() {
        assertThat(registry.resolve("требование проекта").canonicalKey()).isEqualTo("project.requirements");
        assertThat(registry.resolve("архитектурный подход").canonicalKey()).isEqualTo("project.approach");
        assertThat(registry.resolve("срок проекта").canonicalKey()).isEqualTo("project.deadline");
        assertThat(registry.resolve("статус проекта").canonicalKey()).isEqualTo("project.status");
        assertThat(registry.resolve("версия проекта").canonicalKey()).isEqualTo("project.version");
        assertThat(registry.resolve("project.decision").canonicalKey()).isEqualTo("project.decisions");
        assertThat(registry.resolve("project.decision").policy()).isEqualTo(MemoryPolicy.APPEND);
        assertThat(registry.resolve("project.change").canonicalKey()).isEqualTo("project.history");
        assertThat(registry.resolve("project.change").policy()).isEqualTo(MemoryPolicy.APPEND);
        assertThat(registry.resolve("изменение").canonicalKey()).isEqualTo("project.history");
        assertThat(registry.resolve("история изменений").canonicalKey()).isEqualTo("project.history");
        assertThat(registry.resolve("текущая задача").canonicalKey()).isEqualTo("task.current");
        assertThat(registry.resolve("текущая задача").policy()).isEqualTo(MemoryPolicy.DELETE_ON_DONE);
    }

    @Test
    void architectureIsTheSameFactAsSelectedApproach() {
        assertThat(registry.resolve("architecture").canonicalKey()).isEqualTo("project.approach");
        assertThat(registry.resolve("architecture").policy()).isEqualTo(MemoryPolicy.REPLACE);
        assertThat(registry.resolve("архитектура").canonicalKey()).isEqualTo("project.approach");
        assertThat(registry.resolve("project.architecture").canonicalKey()).isEqualTo("project.approach");
    }

    @Test
    void fieldNameAtEndWinsOverGenericProjectWord() {
        assertThat(registry.resolve("проект срок").canonicalKey()).isEqualTo("project.deadline");
        assertThat(registry.resolve("проект статус").canonicalKey()).isEqualTo("project.status");
        assertThat(registry.resolve("проект версия").canonicalKey()).isEqualTo("project.version");
        assertThat(registry.resolve("проект бюджет").canonicalKey()).isEqualTo("project.budget");
        assertThat(registry.resolve("проект требования").canonicalKey()).isEqualTo("project.requirements");
        assertThat(registry.resolve("проект подход").canonicalKey()).isEqualTo("project.approach");
        assertThat(registry.resolve("срок проект").canonicalKey()).isEqualTo("project.deadline");
        assertThat(registry.resolve("проект").canonicalKey()).isNotEqualTo("project.name");
    }

    @Test
    void temporaryFactsAreDeletedOnDone() {
        assertThat(registry.resolve("временный факт").policy()).isEqualTo(MemoryPolicy.DELETE_ON_DONE);
        assertThat(registry.resolve("заметка").policy()).isEqualTo(MemoryPolicy.DELETE_ON_DONE);
        assertThat(registry.resolve("task.custom").policy()).isEqualTo(MemoryPolicy.DELETE_ON_DONE);
        assertThat(registry.resolve("temp.custom").policy()).isEqualTo(MemoryPolicy.DELETE_ON_DONE);
        assertThat(registry.resolve("блокер").policy()).isEqualTo(MemoryPolicy.DELETE_ON_DONE);
    }

    @Test
    void unknownKeyIsCanonicalizedAndDefaultsToReplace() {
        MemoryRule rule = registry.resolve("Любимый  цвет");
        assertThat(rule.canonicalKey()).isEqualTo("любимый.цвет");
        assertThat(rule.policy()).isEqualTo(MemoryPolicy.REPLACE);
    }

    @Test
    void everyRuleHasUniqueCanonicalKeyAndAliases() {
        assertThat(registry.rules()).extracting(MemoryRule::canonicalKey).doesNotHaveDuplicates();
        assertThat(registry.rules()).allSatisfy(rule -> {
            assertThat(rule.title()).isNotBlank();
            assertThat(rule.policy()).isNotNull();
            assertThat(rule.aliases()).isNotEmpty();
        });
    }
}
