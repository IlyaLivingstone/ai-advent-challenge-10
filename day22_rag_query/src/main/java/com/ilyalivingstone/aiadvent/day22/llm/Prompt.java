package com.ilyalivingstone.aiadvent.day22.llm;

import java.util.Objects;

/**
 * Deterministic, fully assembled prompt. {@code sha256} covers
 * {@code system + "\n\n" + user} encoded as UTF-8.
 */
public record Prompt(String system, String user, String sha256) {

    public Prompt {
        Objects.requireNonNull(system, "system");
        Objects.requireNonNull(user, "user");
        Objects.requireNonNull(sha256, "sha256");
        if (!sha256.matches("[0-9a-f]{64}")) {
            throw new IllegalArgumentException("sha256 must be 64 lowercase hex characters");
        }
    }

    /** Prompts may contain private corpus text, so the default record toString is not used. */
    @Override
    public String toString() {
        return "Prompt[sha256=" + sha256 + ", systemChars=" + system.length()
                + ", userChars=" + user.length() + ']';
    }
}
