pluginManagement { repositories { mavenCentral(); gradlePluginPortal() } }
rootProject.name = "day33-monitoring"
include(":backend", ":ai", ":shared:domain", ":shared:client", ":contract")
