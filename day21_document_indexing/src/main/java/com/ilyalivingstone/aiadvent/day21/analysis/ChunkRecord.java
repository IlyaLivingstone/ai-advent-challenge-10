package com.ilyalivingstone.aiadvent.day21.analysis;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Запись JSONL нарезки в терминах сравнения: нормализованные поля + результат
 * выравнивания на документ корпуса. Смещения {@code startOffset/endOffset} —
 * code points, как и {@code startChar/endChar} во входном JSONL.
 */
public final class ChunkRecord {

    public final int index;
    public final String chunkId;
    public final String path;
    public final String file;
    public final String text;
    public final Integer startLine;
    public final Integer endLine;
    public final Integer startChar;
    public final Integer endChar;
    public final boolean synthetic;
    public final String source;
    public final String title;
    public final String section;
    public final String symbol;
    public final String fqn;
    public final String symbolKind;
    public final String chunkType;
    public final Integer declaredChars;
    public final JsonNode row;
    public final int charsCodePoints;
    public final int charsUtf16;

    public CorpusModel.Document doc;
    public Integer startOffset;
    public Integer endOffset;
    public String alignment = "unaligned";
    public String resolutionNote;

    public ChunkRecord(int index, String chunkId, String path, String file, String text,
                       Integer startLine, Integer endLine, Integer startChar, Integer endChar,
                       boolean synthetic, String source, String title, String section,
                       String symbol, String fqn, String symbolKind, String chunkType,
                       Integer declaredChars, JsonNode row) {
        this.index = index;
        this.chunkId = chunkId;
        this.path = path;
        this.file = file;
        this.text = text;
        this.startLine = startLine;
        this.endLine = endLine;
        this.startChar = startChar;
        this.endChar = endChar;
        this.synthetic = synthetic;
        this.source = source;
        this.title = title;
        this.section = section;
        this.symbol = symbol;
        this.fqn = fqn;
        this.symbolKind = symbolKind;
        this.chunkType = chunkType;
        this.declaredChars = declaredChars;
        this.row = row;
        this.charsCodePoints = CodePoints.length(text);
        this.charsUtf16 = CodePoints.utf16Units(text);
    }
}
