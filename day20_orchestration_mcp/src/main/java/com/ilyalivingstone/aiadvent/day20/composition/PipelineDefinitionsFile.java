package com.ilyalivingstone.aiadvent.day20.composition;

import java.util.List;

/** Формат файла pipeline-definitions.json. */
public record PipelineDefinitionsFile(List<PipelineDefinition> definitions) {
    public PipelineDefinitionsFile {
        definitions = definitions == null ? List.of() : List.copyOf(definitions);
    }
}
