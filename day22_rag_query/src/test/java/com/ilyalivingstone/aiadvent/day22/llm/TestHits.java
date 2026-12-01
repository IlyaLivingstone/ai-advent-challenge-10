package com.ilyalivingstone.aiadvent.day22.llm;

import com.ilyalivingstone.aiadvent.day22.retrieval.SearchHit;

/** Small factory for safe synthetic hits used by LLM-layer tests. */
final class TestHits {

    private TestHits() {
    }

    static SearchHit hit(String chunkId, String file, String section, int startLine, int endLine, String text) {
        return new SearchHit(chunkId, "article", "Synthetic fixture", file, section,
                startLine, endLine, text, false,
                1, 1.5, 1, 0.75, 0.032);
    }

    static SearchHit hit(String chunkId, String text) {
        return hit(chunkId, "docs/" + chunkId + ".md", "Section " + chunkId, 1, 3, text);
    }
}
