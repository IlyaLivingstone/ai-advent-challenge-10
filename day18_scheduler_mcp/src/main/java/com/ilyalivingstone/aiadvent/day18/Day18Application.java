package com.ilyalivingstone.aiadvent.day18;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class Day18Application {
    public static void main(String[] args) {
        SpringApplication.run(Day18Application.class, args);
    }
}
