plugins {
    id("com.android.application") version "8.3.2"
    kotlin("android") version "1.9.22"
    kotlin("kapt") version "1.9.22"
}
android {
    namespace = "brain.mobile"
    compileSdk = 34
    defaultConfig {
        applicationId = "brain.mobile"
        minSdk = 26
        targetSdk = 34
        versionCode = 2
        versionName = "2.0"
        val isolated = providers.gradleProperty("isolated").orNull == "true"
        // CI debug keys are ephemeral. Never require removing an existing installation.
        val legacy = providers.gradleProperty("legacyId").orNull == "true"
        if (isolated) applicationIdSuffix = ".local32"
        else if (!legacy) applicationIdSuffix = ".agent32"
        val apiOrigin = if (isolated) "http://10.0.2.2:8032/" else "https://"
        buildConfigField("String", "DEFAULT_API_ORIGIN", "\"$apiOrigin\"")
        resValue("string", "app_name", if (isolated) "Second Brain · Day 32" else "Second Brain · Агент")
    }
    buildFeatures { compose = true; buildConfig = true }
    composeOptions { kotlinCompilerExtensionVersion = "1.5.10" }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    sourceSets["main"].java.srcDirs("../shared/domain/src/main/java", "../contract/generated/kotlin")
    packaging.resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.04.01"))
    implementation("androidx.activity:activity-compose:1.9.0")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.7.0")
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    kapt("androidx.room:room-compiler:2.6.1")
    implementation("androidx.work:work-runtime-ktx:2.9.0")
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation("com.squareup.retrofit2:converter-gson:2.11.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:3.14.9")
}
