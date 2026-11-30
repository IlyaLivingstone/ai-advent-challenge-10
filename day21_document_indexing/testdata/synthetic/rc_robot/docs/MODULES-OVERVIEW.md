# Synthetic rc-robot documentation (fixture)

This article is a synthetic fixture. It describes a fictional module overview
and is used only by the Java JUnit corpus-ingest tests.

## Modules

| Module | Role |
|--------|------|
| sample-transport | synthetic example of a transport service |
| sample-core | synthetic example of a core service |
| sample-ui | synthetic example of a web client |

## Data flow

1. A file is discovered on a remote endpoint.
2. The file is stored in object storage.
3. An event is published to a message broker.
4. A journal row records the transfer.

## Notes

No real host names, credentials or business rules are present in this fixture.
The text is deliberately generic and reproducible.
