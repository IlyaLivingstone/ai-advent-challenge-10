pluginManagement { repositories { mavenCentral(); gradlePluginPortal() } }
rootProject.name = "second-brain"
include(":backend", ":ai", ":shared:domain", ":shared:client", ":contract")
