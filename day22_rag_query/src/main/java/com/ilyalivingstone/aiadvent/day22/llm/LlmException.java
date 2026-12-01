package com.ilyalivingstone.aiadvent.day22.llm;

import java.io.Serial;
import java.util.Objects;

/**
 * Safe LLM failure. The message never contains the API key, the
 * {@code Authorization} header, the prompt or the response body; only the
 * HTTP status, a request id (when the provider returns one) and the failure
 * kind are exposed. Callers map {@link Kind} to CLI exit codes.
 */
public class LlmException extends Exception {

    @Serial
    private static final long serialVersionUID = 1L;

    public enum Kind {
        /** Missing API key or invalid client configuration. */
        CONFIG,
        /** Network failure or timeout after the configured retries. */
        TRANSPORT,
        /** Non-2xx HTTP status after the configured retries. */
        HTTP,
        /** 2xx status but an unparsable/unexpected response payload. */
        RESPONSE
    }

    private final Kind kind;
    private final int status;
    private final String requestId;

    public LlmException(Kind kind, int status, String message) {
        this(kind, status, null, message, null);
    }

    public LlmException(Kind kind, int status, String requestId, String message) {
        this(kind, status, requestId, message, null);
    }

    public LlmException(Kind kind, int status, String requestId, String message, Throwable cause) {
        super(safe(kind, status, requestId, message), cause);
        this.kind = Objects.requireNonNull(kind, "kind");
        this.status = status;
        this.requestId = requestId;
    }

    private static String safe(Kind kind, int status, String requestId, String message) {
        StringBuilder sb = new StringBuilder();
        sb.append(message == null || message.isBlank() ? "LLM request failed" : message);
        if (status > 0 && !messageAlreadyHasStatus(message, status)) {
            sb.append(" (status=").append(status).append(')');
        }
        if (requestId != null && !requestId.isBlank()) {
            sb.append(" (request-id=").append(requestId).append(')');
        }
        return sb.toString();
    }

    private static boolean messageAlreadyHasStatus(String message, int status) {
        return message != null && message.contains("HTTP " + status);
    }

    public Kind kind() {
        return kind;
    }

    /** HTTP status, or {@code 0} when the failure happened before a response. */
    public int status() {
        return status;
    }

    /** Provider request id when available; never contains credentials. */
    public String requestId() {
        return requestId;
    }
}
