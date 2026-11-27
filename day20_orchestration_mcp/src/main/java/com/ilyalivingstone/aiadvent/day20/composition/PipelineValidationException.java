package com.ilyalivingstone.aiadvent.day20.composition;

/** Некорректное определение пайплайна или аргументы запуска (HTTP 400). */
public class PipelineValidationException extends RuntimeException {
    public PipelineValidationException(String message) {
        super(message);
    }
}
