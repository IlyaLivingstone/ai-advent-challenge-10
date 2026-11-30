# Synthetic test fixtures

Everything in this directory is synthetic and safe to commit. No content,
identifier, host name or credential is copied from a real repository.

Layout:

```
synthetic/
├── config/corpus.synthetic.json     # ingest config used by CorpusIngestorTest
├── service/                         # fake "rc-robot-transport-srv" source root
│   ├── docs/sample-service.md       # article fixture
│   ├── process/SampleFlow.bpmn      # BPMN fixture
│   ├── src/main/java/com/example/Sample.java
│   ├── src/main/resources/…         # present but never selected
│   ├── src/test/…                   # present to prove src/test/** exclusion
│   └── target/generated.txt         # present to prove target/** exclusion
├── rc_robot/docs/MODULES-OVERVIEW.md # fake rc-robot docs article
└── pdf/synthetic-sample.pdf         # handcrafted two-page PDF fixture
```

The PDF is a minimal handcrafted file (two pages, ASCII text) used to verify
PDFBox extraction, page markers and page counting without network access.
Its SHA-256 is pinned in `config/corpus.synthetic.json`, so an accidental change
fails the ingest instead of silently changing the fixture.

JUnit tests (`src/test/java/.../day21`) run with temporary corpus directories
via `@TempDir` and never contact the network. The fake
`service/target/generated.txt` is intentionally tracked: it proves that Maven
`target/` is ignored only at the project root.
