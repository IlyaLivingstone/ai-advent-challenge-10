package com.example;

/**
 * Synthetic fixture class for the ingest tests. No production code.
 */
public class Sample {

    private final String name;

    public Sample(String name) {
        this.name = name;
    }

    public String getName() {
        return name;
    }

    public int add(int left, int right) {
        return left + right;
    }

    public boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
