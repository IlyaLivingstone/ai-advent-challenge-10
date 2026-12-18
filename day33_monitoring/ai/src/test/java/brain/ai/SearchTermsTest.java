package brain.ai;

import static org.assertj.core.api.Assertions.assertThat;

import brain.Knowledge.Enrichment;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class SearchTermsTest {
    private static Enrichment parse(String fields) {
        return AiAnswers.enrichment(UUID.randomUUID(), "Утепление дома", """
                {"title":"Дом","summary":"Утепление","category":"Ремонт","tags":["дом"],"tasks":[]%s}
                """.formatted(fields));
    }

    @Test void oldRepliesAndMalformedOptionalFieldsDoNotFailEnrichment() {
        var old = new Enrichment("Дом", "Утепление", List.of("дом"), "Ремонт", List.of());
        assertThat(parse("")).isEqualTo(old);
        assertThat(parse(",\"associations\":null,\"alternativeQueries\":{}")).isEqualTo(old);
    }

    @Test void hintsAreSeparatedFromFactsAndDeduplicatedAcrossFields() {
        var result = parse("""
                ,"associations":[" Стройка ","СТРОЙКА",null,{},12,"  ","bad\\u0000term","bad\\ud800","%s"],
                "alternativeQueries":["стройка","Как утеплить дом?"]
                """.formatted("x".repeat(121)));
        assertThat(result).isEqualTo(new Enrichment("Дом", "Утепление", List.of("дом"), "Ремонт", List.of(),
                List.of("стройка", "как утеплить дом?")));
    }

    @Test void contextIsOptionalBoundedAndNotMergedIntoMetadata() {
        var result = parse("""
                ,"associations":["стройка"],"contextTerms":[null,"",{},"МОС.РУ","mos.ru","стройка","МФЦ","лишнее"]
                """);
        assertThat(result.contextTerms()).containsExactly("mos.ru", "мфц");
        assertThat(result.searchTerms()).containsExactly("стройка");
        assertThat(parse(",\"contextTerms\":{}")).isEqualTo(parse(""));
    }

    @Test void associationAndQueryBudgetsAreIndependent() {
        String longest = "я".repeat(120);
        var result = parse("""
                ,"associations":["1","2","3","4","5","6","7","8","9"],
                "alternativeQueries":["1","a","b","c","%s","d"]
                """.formatted(longest));
        assertThat(result.searchTerms()).containsExactly("1", "2", "3", "4", "5", "6", "7", "8", "a", "b", "c", longest);
    }
}
