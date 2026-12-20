package brain.server;

import brain.HybridSearch;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name = "brain.worker.enabled", havingValue = "true", matchIfMissing = true)
class TaskSearchWorker {
    private final ObjectProvider<HybridSearch> search;

    TaskSearchWorker(ObjectProvider<HybridSearch> search) { this.search = search; }

    @Scheduled(fixedDelay = 500)
    void tick() {
        var service = search.getIfAvailable();
        if (service == null) return;
        try { service.indexNextTask(); }
        catch (RuntimeException failure) {
            LoggerFactory.getLogger(TaskSearchWorker.class).warn("Task search index temporarily unavailable");
        }
        try { service.indexNextNote(); }
        catch (RuntimeException failure) {
            LoggerFactory.getLogger(TaskSearchWorker.class).warn("Note search index temporarily unavailable");
        }
    }
}
