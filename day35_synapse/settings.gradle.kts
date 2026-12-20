pluginManagement { repositories { mavenCentral(); gradlePluginPortal() } }
rootProject.name = "day35-synapse"
include(":backend", ":ai", ":shared:domain", ":shared:client", ":contract")
