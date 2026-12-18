package brain.ai;

import brain.Agent;
import brain.HybridSearch;
import brain.Knowledge;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Configuration(proxyBeanMethods = false)
public class KnowledgeConfiguration {
    @Bean(destroyMethod = "close")
    Embeddings brainEmbeddings(@Value("${BRAIN_MODEL_DIR:}") String directory) {
        return LocalBge.load(directory);
    }

    @Bean
    HybridSearch hybridSearch(JdbcTemplate jdbc, Embeddings embeddings, PlatformTransactionManager transactions) {
        return new LibrarySearch(jdbc, embeddings, new TransactionTemplate(transactions));
    }

    @Bean
    Knowledge knowledge(JdbcTemplate jdbc, PlatformTransactionManager transactions, Embeddings embeddings, ObjectProvider<LlmTelemetry.Sink> telemetry,
                        @Value("${DEEPSEEK_API_KEY:}") String key,
                        @Value("${BRAIN_DEEPSEEK_BASE_URL:https://api.deepseek.com}") String base,
                        @Value("${BRAIN_DEEPSEEK_MODEL:deepseek-chat}") String modelId) {
        var tx = new TransactionTemplate(transactions);
        tx.setTimeout(40);
        return new SecondBrainKnowledge(new KnowledgeStore(jdbc), tx, embeddings,
                new DeepSeek(key, base, modelId, telemetry.getIfAvailable(() -> LlmTelemetry.Sink.NOOP)));
    }

    @Bean
    Agent agent(ObjectProvider<LlmTelemetry.Sink> telemetry, @Value("${DEEPSEEK_API_KEY:}") String key,
                @Value("${BRAIN_DEEPSEEK_BASE_URL:https://api.deepseek.com}") String base,
                @Value("${BRAIN_DEEPSEEK_MODEL:deepseek-chat}") String modelId) {
        return new ToolAgent(new AgentCompletions(key, base, modelId, telemetry.getIfAvailable(() -> LlmTelemetry.Sink.NOOP)));
    }
}
