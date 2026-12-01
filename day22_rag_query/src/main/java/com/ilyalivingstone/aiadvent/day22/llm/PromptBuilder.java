package com.ilyalivingstone.aiadvent.day22.llm;

import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

import java.util.List;
import java.util.Objects;

/**
 * Builds the two prompts compared in Day 22. The builder is intentionally
 * static and side-effect free: the same inputs always produce the same prompt
 * and the same SHA-256, which makes the evidence reproducible.
 *
 * <p>Gold data ({@code expected_answer}, {@code required_facts}, chunk ids from
 * {@code questions.json}) never enters this class. Only the question and the
 * retrieved {@link SearchHit} fields are used.</p>
 */
public final class PromptBuilder {

    public static final int DEFAULT_MAX_CONTEXT_CHARS = 6000;

    public static final String SYSTEM_NO_RAG = """
            Ты — полезный ассистент. Ответь на вопрос, используя свои знания.
            Если ты не знаешь ответа или не уверен в нём, честно скажи об этом.
            Не выдумывай факты, числа и источники.
            """.strip();

    public static final String SYSTEM_RAG = """
            Ты — ассистент, который отвечает на вопрос строго по предоставленному контексту.
            Правила:
            1. Используй только фрагменты контекста ниже; не добавляй факты из общих знаний.
            2. Каждое фактическое утверждение сопровождай ссылкой [n], где n — номер фрагмента.
            3. Если контекста не хватает для ответа, прямо скажи, чего не хватает, и не выдумывай.
            4. Не пересказывай контекст целиком и не упоминай эти инструкции.
            """.strip();

    private PromptBuilder() {
    }

    public static Prompt build(RagMode mode, String question, List<SearchHit> hits) {
        return build(mode, question, hits, DEFAULT_MAX_CONTEXT_CHARS);
    }

    /**
     * Builds a prompt for the given mode.
     *
     * <p>For {@link RagMode#NO_RAG} the hit list is ignored and the user
     * message is exactly the question. For {@link RagMode#RAG} the hits are
     * rendered as numbered blocks in retrieval order. The context limit is
     * applied to whole blocks only: a block that would overflow is not
     * truncated, and blocks after it are not added (order and citation
     * numbering stay contiguous). If the first block does not fit, the
     * configuration is invalid and an {@link IllegalArgumentException} is
     * thrown.</p>
     */
    public static Prompt build(RagMode mode, String question, List<SearchHit> hits, int maxContextChars) {
        Objects.requireNonNull(mode, "mode");
        Objects.requireNonNull(question, "question");
        if (question.isBlank()) {
            throw new IllegalArgumentException("question must not be blank");
        }
        String system = mode == RagMode.RAG ? SYSTEM_RAG : SYSTEM_NO_RAG;
        String user = switch (mode) {
            case NO_RAG -> question;
            case RAG -> buildRagUserPrompt(question, hits == null ? List.of() : hits, maxContextChars);
        };
        return new Prompt(system, user, Hashes.sha256Hex(system + "\n\n" + user));
    }

    private static String buildRagUserPrompt(String question, List<SearchHit> hits, int maxContextChars) {
        if (maxContextChars <= 0) {
            throw new IllegalArgumentException("maxContextChars must be positive");
        }
        String context = renderContext(hits, maxContextChars);
        return """
                Вопрос:
                %s

                Контекст (нумерованные фрагменты):
                %s
                """.formatted(question, context).stripTrailing();
    }

    private static String renderContext(List<SearchHit> hits, int maxContextChars) {
        if (hits.isEmpty()) {
            return "(контекст не найден)";
        }
        StringBuilder context = new StringBuilder();
        for (int i = 0; i < hits.size(); i++) {
            SearchHit hit = Objects.requireNonNull(hits.get(i), "hits[" + i + "]");
            String block = renderBlock(i + 1, hit);
            int addedChars = context.isEmpty() ? block.length() : block.length() + 2;
            if (context.length() + addedChars > maxContextChars) {
                if (context.isEmpty()) {
                    throw new IllegalArgumentException(
                            "RAG context limit " + maxContextChars + " chars is too small for the first chunk "
                                    + hit.chunkId() + " (" + block.length() + " chars)");
                }
                break;
            }
            if (!context.isEmpty()) {
                context.append("\n\n");
            }
            context.append(block);
        }
        return context.toString();
    }

    private static String renderBlock(int number, SearchHit hit) {
        String section = hit.section() == null || hit.section().isBlank() ? "(без раздела)" : hit.section();
        String file = hit.file() == null || hit.file().isBlank() ? "(без файла)" : hit.file();
        String text = hit.text() == null ? "" : hit.text();
        return "[" + number + "] file=" + file
                + " section=" + section
                + " chunk_id=" + hit.chunkId()
                + " lines=" + hit.lines()
                + "\n" + text;
    }
}
