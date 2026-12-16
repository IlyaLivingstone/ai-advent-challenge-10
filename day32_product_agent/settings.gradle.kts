pluginManagement { repositories { mavenCentral(); gradlePluginPortal() } }
rootProject.name = "product-agent"
include(":backend", ":ai", ":shared:domain", ":shared:client", ":contract")
