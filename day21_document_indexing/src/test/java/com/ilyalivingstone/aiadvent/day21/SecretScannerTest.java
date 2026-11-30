package com.ilyalivingstone.aiadvent.day21;

import com.ilyalivingstone.aiadvent.day21.corpus.SecretScanner;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SecretScannerTest {

    @Test
    void detectsPrivateKey() {
        assertEquals(List.of("private-key"), SecretScanner.scan(
                "-----BEGIN RSA PRIVATE KEY-----\nsynthetic\n-----END RSA PRIVATE KEY-----\n"));
    }

    @Test
    void detectsLiteralSecretAndCredentialsUrl() {
        assertTrue(SecretScanner.scan("String password = \"s3cr3t-value\";").contains("literal-secret"));
        assertTrue(SecretScanner.scan("jdbc:postgresql://user:pass@host/db").contains("credentials-in-url"));
        assertTrue(SecretScanner.scan("key AKIAABCDEFGHIJKLMNOP").contains("aws-access-key"));
    }

    @Test
    void cleanTextPasses() {
        assertTrue(SecretScanner.scan("class A { int value = 1; }").isEmpty());
    }
}
