package com.ilyalivingstone.aiadvent.day16;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class Day16Application {
    public static void main(String[] args) {
        SpringApplication.run(Day16Application.class, args);
    }
}
