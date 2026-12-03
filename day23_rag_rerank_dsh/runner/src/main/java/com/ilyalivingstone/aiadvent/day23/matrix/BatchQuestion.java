package com.ilyalivingstone.aiadvent.day23.matrix;

import java.util.List;
import java.util.Map;

/** Вопрос batch-запроса: id, исходный query и gold для каждого индекса. */
public record BatchQuestion(String id, String query, Map<String, Gold> gold) {

    public BatchQuestion {
        gold = Map.copyOf(gold);
    }

    public Gold goldFor(String index) {
        Gold value = gold.get(index);
        if (value == null) {
            throw new IllegalArgumentException("нет gold для индекса '" + index + "' у вопроса " + id);
        }
        return value;
    }

    /** Gold одного индекса: все чанки и минимальный required-набор. */
    public record Gold(List<String> chunkIds, List<String> requiredChunkIds) {

        public Gold {
            chunkIds = List.copyOf(chunkIds);
            requiredChunkIds = List.copyOf(requiredChunkIds);
        }
    }
}
