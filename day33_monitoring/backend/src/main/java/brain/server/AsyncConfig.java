package brain.server;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

@Configuration
@EnableScheduling
class AsyncConfig {
    @Bean(destroyMethod = "shutdownNow") ExecutorService streamExecutor() {
        return Executors.newVirtualThreadPerTaskExecutor();
    }

    @Bean ThreadPoolTaskScheduler taskScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(3);
        scheduler.setThreadNamePrefix("brain-scheduler-");
        return scheduler;
    }
}
