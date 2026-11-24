package com.ilyalivingstone.aiadvent.day17;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class Day17Application {
    public static void main(String[] args) {
        SpringApplication.run(Day17Application.class, args);
    }
}
