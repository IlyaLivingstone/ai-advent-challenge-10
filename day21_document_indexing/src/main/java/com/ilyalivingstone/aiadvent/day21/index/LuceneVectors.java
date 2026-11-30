package com.ilyalivingstone.aiadvent.day21.index;

import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.FloatVectorValues;
import org.apache.lucene.index.LeafReader;
import org.apache.lucene.index.LeafReaderContext;
import org.apache.lucene.search.DocIdSetIterator;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Чтение сохранённых векторов bge-m3 напрямую из Lucene.
 *
 * <p>Экспорт и независимая проверка не должны доверять кэшу
 * {@code vectors.bin}: векторы читаются из HNSW-поля {@link Fields#VECTOR}
 * через {@link FloatVectorValues} и сопоставляются с Lucene doc id.</p>
 */
public final class LuceneVectors {

    private LuceneVectors() {
    }

    /** doc id → вектор для всех документов листьев, где поле есть. */
    public static Map<Integer, float[]> readAll(DirectoryReader reader, String field) throws IOException {
        Map<Integer, float[]> vectors = new LinkedHashMap<>();
        for (LeafReaderContext context : reader.leaves()) {
            LeafReader leaf = context.reader();
            FloatVectorValues values = leaf.getFloatVectorValues(field);
            if (values == null) {
                continue;
            }
            int docBase = context.docBase;
            KnnVectorIterator iterator = new KnnVectorIterator(values);
            for (int ord = iterator.nextOrd(); ord >= 0; ord = iterator.nextOrd()) {
                int docId = docBase + iterator.docId();
                vectors.put(docId, values.vectorValue(ord).clone());
            }
        }
        return vectors;
    }

    /** Размерность векторного поля или {@code 0}, если поля нет. */
    public static int dimension(DirectoryReader reader, String field) throws IOException {
        for (LeafReaderContext context : reader.leaves()) {
            FloatVectorValues values = context.reader().getFloatVectorValues(field);
            if (values != null) {
                return values.dimension();
            }
        }
        return 0;
    }

    /** Обёртка над итератором Lucene 10: docID + ord. */
    private static final class KnnVectorIterator {

        private final FloatVectorValues values;
        private final FloatVectorValues.DocIndexIterator iterator;
        private int docId = -1;

        private KnnVectorIterator(FloatVectorValues values) {
            this.values = values;
            this.iterator = values.iterator();
        }

        int nextOrd() throws IOException {
            int doc = iterator.nextDoc();
            if (doc == DocIdSetIterator.NO_MORE_DOCS) {
                return -1;
            }
            this.docId = doc;
            return iterator.index();
        }

        int docId() {
            return docId;
        }
    }
}
