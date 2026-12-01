package com.ilyalivingstone.aiadvent.day22.llm;

import java.net.URI;
import java.time.Duration;
import java.util.Map;

/**
 * Small HTTP seam so the DeepSeek client can be tested offline. Implementations
 * must not log the request headers (they contain the bearer token) or the body.
 */
public interface LlmTransport extends AutoCloseable {

    /**
     * Performs one HTTP POST. Headers, body and timeout are supplied by the
     * client. A non-2xx status is returned as data, not thrown; only network
     * failures and timeouts are reported as {@link java.io.IOException}.
     */
    TransportResponse post(URI endpoint, Map<String, String> headers, String jsonBody, Duration timeout)
            throws java.io.IOException;

    @Override
    default void close() {
    }
}
