package com.ilyalivingstone.aiadvent.day18.scheduler;

import java.time.Clock;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** Часы планировщика; внедряются, чтобы тесты могли фиксировать время. */
@Configuration
public class SchedulerClockConfiguration {

    @Bean
    public Clock schedulerClock() {
        return Clock.systemUTC();
    }
}
