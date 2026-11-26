package com.ilyalivingstone.aiadvent.day19.composition;

/** Определение пайплайна не найдено (HTTP 404). */
public class PipelineNotFoundException extends RuntimeException {
    public PipelineNotFoundException(String id) {
        super("Определение пайплайна не найдено: " + id);
    }
}
