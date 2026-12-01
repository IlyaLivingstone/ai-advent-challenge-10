package com.ilyalivingstone.aiadvent.day22.llm;

/**
 * Two answer modes compared in Day 22. The same model, temperature and token
 * budget are used in both; only the presence of retrieved context differs.
 */
public enum RagMode {
    RAG("rag"),
    NO_RAG("no-rag");

    private final String cliValue;

    RagMode(String cliValue) {
        this.cliValue = cliValue;
    }

    /** CLI spelling: {@code rag} or {@code no-rag}. */
    public String cliValue() {
        return cliValue;
    }

    public static RagMode parse(String value) {
        if (value == null) {
            throw new IllegalArgumentException("mode is required: rag or no-rag");
        }
        for (RagMode mode : values()) {
            if (mode.cliValue.equalsIgnoreCase(value.trim())) {
                return mode;
            }
        }
        throw new IllegalArgumentException("unknown mode '" + value + "': expected rag or no-rag");
    }
}
