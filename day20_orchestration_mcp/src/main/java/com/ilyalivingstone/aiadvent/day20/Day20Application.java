package com.ilyalivingstone.aiadvent.day20;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class Day20Application {
    public static void main(String[] args) {
        SpringApplication.run(Day20Application.class, args);
    }
}
