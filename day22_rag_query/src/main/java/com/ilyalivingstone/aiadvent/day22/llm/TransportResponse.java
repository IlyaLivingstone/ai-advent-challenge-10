package com.ilyalivingstone.aiadvent.day22.llm;

/**
 * Raw transport result. {@code body} is the provider payload and must not be
 * copied into logs or exception messages.
 *
 * @param status    HTTP status code
 * @param body      response body, never {@code null}
 * @param requestId provider request id from a response header, or {@code null}
 */
public record TransportResponse(int status, String body, String requestId) {

    public TransportResponse {
        body = body == null ? "" : body;
    }
}
