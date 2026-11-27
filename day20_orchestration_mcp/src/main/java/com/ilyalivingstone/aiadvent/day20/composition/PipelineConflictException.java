package com.ilyalivingstone.aiadvent.day20.composition;

/** Конфликт версии или дубликат id определения (HTTP 409). */
public class PipelineConflictException extends RuntimeException {
    public PipelineConflictException(String message) {
        super(message);
    }
}
