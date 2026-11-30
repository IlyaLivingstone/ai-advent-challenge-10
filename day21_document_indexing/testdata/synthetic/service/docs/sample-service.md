# Synthetic sample service (fixture)

This file is a synthetic fixture for the Java JUnit corpus-ingest tests. It
contains no content from any real repository. It exists to exercise Markdown
extraction, heading paths and the corpus manifest.

## Purpose

The ingest tool copies this file into an A3Lab-like corpus, normalizes line
endings and records SHA-256, byte and character counts.

### Details

- Deterministic normalization keeps the heading structure intact.
- The fixture is intentionally short so tests stay fast.
- All identifiers (`com.example`) are reserved for examples.

## Table

| Field | Meaning |
|-------|---------|
| path  | corpus-relative path |
| bytes | size of the extracted file |
| chars | character count used for page-equivalent |

## Example snippet

```text
Synthetic paragraph one.
Synthetic paragraph two.
```

End of synthetic sample.
