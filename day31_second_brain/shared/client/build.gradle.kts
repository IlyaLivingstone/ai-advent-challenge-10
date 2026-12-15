plugins { kotlin("jvm") version "1.9.22" }
kotlin { jvmToolchain(21) }
dependencies { implementation("com.squareup.retrofit2:retrofit:2.11.0") }

kotlin.sourceSets.main { kotlin.srcDir("../../contract/generated/kotlin") }
