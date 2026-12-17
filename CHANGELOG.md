# Changelog

## 0.1.1

- Fix: the nodes failed to load ("Class could not be found") when another community node had installed an older `n8n-workflow` next to this package. `NodeConnectionTypes` is no longer required, the plain value `main` is used as a fallback.

## 0.1.0

- Node **AI Data Veil**: veils personal data in a text. Two outputs: *Veiled* (for the AI) and *Mapping* (not for the AI).
- Node **AI Data Veil Restore**: puts the real values back, locally, from the mapping of the same run or from a saved token.
- Credential **AI Data Veil API** with an optional Mapping Secret.
