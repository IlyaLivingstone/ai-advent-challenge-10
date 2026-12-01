package com.ilyalivingstone.aiadvent.day22.index;

import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.LowerCaseFilter;
import org.apache.lucene.analysis.TokenStream;
import org.apache.lucene.analysis.Tokenizer;
import org.apache.lucene.analysis.core.FlattenGraphFilter;
import org.apache.lucene.analysis.miscellaneous.PerFieldAnalyzerWrapper;
import org.apache.lucene.analysis.miscellaneous.WordDelimiterGraphFilter;
import org.apache.lucene.analysis.ru.RussianAnalyzer;
import org.apache.lucene.analysis.standard.StandardTokenizer;

import java.util.Map;

/**
 * Анализаторы индекса.
 *
 * <ul>
 *   <li>{@link CodeAnalyzer} — код и смешанный RU/EN текст: StandardTokenizer,
 *       lower-case и WordDelimiterGraphFilter, который режет {@code RC_F},
 *       {@code handleRequest} и {@code core-srv} на части, но сохраняет и
 *       исходный токен;</li>
 *   <li>{@link RussianAnalyzer} — отдельное поле {@code text_ru} для морфологии.</li>
 * </ul>
 *
 * <p>Перенесено из {@code sufler-rc-robot}
 * ({@code ru.a3lab.sufler.search.index.Analyzers}).</p>
 */
public final class Analyzers {

    private Analyzers() {
    }

    /** Анализатор по умолчанию: подходит и для кода, и для запросов. */
    public static Analyzer code() {
        return new CodeAnalyzer();
    }

    /** Набор анализаторов по полям индекса. */
    public static Analyzer perField() {
        return new PerFieldAnalyzerWrapper(
                new CodeAnalyzer(),
                Map.of(Fields.TEXT_RU, new RussianAnalyzer()));
    }

    /** WordDelimiterGraphFilter, который понимает camelCase, snake_case и дефисы. */
    static final class CodeAnalyzer extends Analyzer {

        @SuppressWarnings("deprecation")
        @Override
        protected TokenStreamComponents createComponents(String fieldName) {
            Tokenizer source = new StandardTokenizer();
            TokenStream stream = new LowerCaseFilter(source);
            stream = new WordDelimiterGraphFilter(stream,
                    WordDelimiterGraphFilter.GENERATE_WORD_PARTS
                            | WordDelimiterGraphFilter.GENERATE_NUMBER_PARTS
                            | WordDelimiterGraphFilter.CATENATE_WORDS
                            | WordDelimiterGraphFilter.CATENATE_NUMBERS
                            | WordDelimiterGraphFilter.SPLIT_ON_CASE_CHANGE
                            | WordDelimiterGraphFilter.SPLIT_ON_NUMERICS
                            | WordDelimiterGraphFilter.PRESERVE_ORIGINAL,
                    null);
            stream = new FlattenGraphFilter(stream);
            return new TokenStreamComponents(source, stream);
        }
    }
}
