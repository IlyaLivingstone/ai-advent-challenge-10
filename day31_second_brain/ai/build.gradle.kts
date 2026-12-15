plugins { `java-library` }
java { toolchain.languageVersion.set(JavaLanguageVersion.of(21)) }
dependencies {
    implementation(platform("org.springframework.boot:spring-boot-dependencies:3.5.11"))
    implementation(project(":shared:domain"))
    implementation(project(":contract"))
    implementation("org.springframework:spring-jdbc")
    implementation("org.springframework.ai:spring-ai-deepseek:1.1.2")
    implementation("com.microsoft.onnxruntime:onnxruntime:1.20.0")
    // 0.29 bundles CPU natives for Intel macOS as well as Linux and Apple Silicon.
    implementation("ai.djl.huggingface:tokenizers:0.29.0")
    implementation("com.fasterxml.jackson.core:jackson-databind")
    testRuntimeOnly("org.postgresql:postgresql")
    testImplementation("org.flywaydb:flyway-core")
    testRuntimeOnly("org.flywaydb:flyway-database-postgresql")
    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}
tasks.test {
    useJUnitPlatform()
    // Optional integrations depend on a live DB and files outside the Gradle inputs.
    outputs.upToDateWhen { false }
}
