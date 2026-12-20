package brain.server;

import brain.Knowledge;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name = "brain.worker.enabled", havingValue = "true", matchIfMissing = true)
class NoteWorker {
    private static final Logger LOG = LoggerFactory.getLogger(NoteWorker.class);
    private final JobTransactions jobs;
    private final ObjectProvider<Knowledge> knowledge;
    private final LlmGuard llm;

    NoteWorker(JobTransactions jobs, ObjectProvider<Knowledge> knowledge, LlmGuard llm) {
        this.jobs = jobs;
        this.knowledge = knowledge;
        this.llm = llm;
    }

    @Scheduled(fixedDelay = 500)
    void tick() {
        try {
            var lease = jobs.claim();
            if (lease == null) return;
            Knowledge.Enrichment result = null;
            boolean succeeded = false;
            try {
                var ai = knowledge.getIfAvailable();
                if (ai != null) {
                    llm.requested(LlmGuard.Operation.note_enrich);
                    result = ai.process(lease.key().owner(), lease.note());
                    succeeded = true;
                }
            } catch (RuntimeException ex) {
                LOG.warn("Note enrichment failed"); // SDK errors can include credentials or note content.
            }
            jobs.finish(lease, result, succeeded);
        } catch (RuntimeException ex) {
            LOG.warn("Note queue temporarily unavailable");
        }
    }
}
