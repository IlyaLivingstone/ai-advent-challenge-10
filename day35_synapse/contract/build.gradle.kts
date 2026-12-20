plugins { `java-library` }
java { toolchain.languageVersion.set(JavaLanguageVersion.of(21)) }
dependencies {
    api(platform("org.springframework.boot:spring-boot-dependencies:3.5.11"))
    api("org.springframework:spring-webmvc")
    api("jakarta.validation:jakarta.validation-api")
}

sourceSets.main { java.srcDir("generated/java") }
tasks.register<Exec>("generateApi") { commandLine("python3", "generate.py") }
tasks.register<Exec>("checkApi") { commandLine("python3", "generate.py", "--check") }
tasks.check { dependsOn("checkApi") }
