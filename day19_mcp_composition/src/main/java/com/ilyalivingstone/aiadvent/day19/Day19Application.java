package com.ilyalivingstone.aiadvent.day19;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class Day19Application {
    public static void main(String[] args) {
        SpringApplication.run(Day19Application.class, args);
    }
}
