# n8n-nodes-aidataveil

n8n community nodes for [AI Data Veil](https://aidataveil.eu): replace names, addresses, emails and other personal data in a text with placeholders **before an AI sees it**, and put the real values back **after** the AI answered.

```
 text ─▶ [AI Data Veil] ─ Veiled ───▶ [your AI] ─▶ [AI Data Veil Restore] ─▶ text with the real values
                │                                           ▲
                └─ Mapping (not connected) ─────────────────┘
```

The mapping of placeholders to the real values **never goes to the AI**: the Veil node sends it to a second output that you leave unconnected. The Restore node reads it from there.

[Installation](#installation) · [Credentials](#credentials) · [AI Data Veil node](#ai-data-veil-node) · [Restore node](#ai-data-veil-restore-node) · [Keeping the mapping from the AI](#keeping-the-mapping-from-the-ai) · [Later runs](#restore-in-a-later-run) · [Privacy](#privacy) · [Development](#development)

## Installation

Follow the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) and install `n8n-nodes-aidataveil`.

## Credentials

1. In AI Data Veil open *Setup → API keys* and create a key (it starts with `veil_` and is shown once).
2. In n8n create the credential **AI Data Veil API** and paste the key.

| Field | Meaning |
|---|---|
| API Key | Your key. |
| Server URL | `https://api.aidataveil.eu`. Change it only if you run AI Data Veil on your own server. |
| Mapping Secret | Optional. Protects the saved mapping token. It never leaves n8n. Without a secret the key is derived from the API key. If you change the secret (or the key), tokens saved earlier can no longer be read. |

The credential test calls `POST /v1/tokens` with a short text. That call is free and is not counted.

## AI Data Veil node

One input, **two outputs**:

| Output | What it holds | Connect it to |
|---|---|---|
| **Veiled** | The item with the veiled text (field `veiledText`), `veil_id`, `veil_summary` (how many of each type, for example `{"PERSON": 3}`) and `veil_usage` (tokens). **No mapping, no token.** | your AI |
| **Mapping (do not connect to AI)** | `veil_id`, `mapping` (a list of `placeholder`, `type`, `original`) and `veil_token` (the same mapping, encrypted). Shown in the output panel of the node. | nothing |

| Parameter | Meaning |
|---|---|
| Text | The text to veil, as an expression, for example `{{ $json.chatInput }}`. Fields of the item that hold exactly this text are removed from the first output. Texts that only contain parts of it are not found: drop other fields yourself if needed. |
| Language | `de`, `en`, `es`, `fr` or `it`. |
| Replace With | *Placeholders* (`[PERSON_1]`, best for programs and for restoring) or *Invented Names* (readable text, restoring is less exact). |
| Output Field | Where the veiled text goes (default `veiledText`). |

Options: *Allowlist*, *Custom Rules* (up to five patterns of your own), *Keep Original Text*, *Mapping Lifetime*, *Mapping Output* (*Readable and Encrypted* or *Encrypted Only*), *Mask Countries*, *Max Wait*, *Placeholder Prefix*, *Rule Set*.

Long texts (over about 1,000 tokens) are processed in the background by AI Data Veil. The node waits for the result (up to *Max Wait*), collects the blocks and confirms the last one, so the server deletes the result.

Every item gets its own `veil_id` and its own token.

## AI Data Veil Restore node

Works on your n8n server only. It makes **no call** to AI Data Veil.

| Parameter | Meaning |
|---|---|
| Operation | *Restore Text*, or *Restore Object* (every text value inside an object or list, for answers in JSON). |
| Text / Object | What to restore. Default `{{ $json.output }}`, the answer of the AI agent. |
| Mapping | Default `{{ $('AI Data Veil').all(1) }}`: the second output of the node named *AI Data Veil* in this run. Change the name if you renamed that node. |
| Output Field | Where the restored text goes (default `restoredText`). |

Options: *Case-Insensitive Matching*, *Restore Without Brackets*, *Unknown Placeholders* (leave, remove or stop with an error), *Veil ID Field*, *Include Input Fields*.

The item gets `veil_restore_report`: how many places were restored and which placeholders were not in the mapping (names only).

How the mapping is found: if the item still has the `veil_id`, it selects the matching mapping. Otherwise the position of the item is used. An AI agent usually passes on only its `output`, so the position does the work.

Limits you should know:
- AIs sometimes change placeholders (case, spaces, brackets). The node copes with that. It does not guess when a placeholder was translated or rewritten.
- With *Invented Names* the node replaces the invented names back, whole words and exact spelling. If two originals got the same invented name, it leaves that name alone and reports it.
- The result contains the real values. Put the node at the end, before a person or a system that may see them. Do not send the result to another AI. An instruction hidden in the text you veiled could make the AI write out more placeholders. Do not pass restored text on to third parties without a look.

## Keeping the mapping from the AI

- Connect **only** the *Veiled* output to your AI node. Leave the *Mapping* output unconnected.
- Give the AI node the veiled field only (`{{ $json.veiledText }}`), never the whole item (`{{ $json }}`).
- Both nodes are deliberately not usable as a tool of an AI agent.
- *Mapping Output → Encrypted Only* keeps nothing readable in the execution data. By default the second output shows the pairs, so that you can check what was replaced. Saved executions contain them as long as n8n keeps executions (the source text is there as well). In sensitive workflows switch off saving of execution data in the workflow settings.

## Restore in a later run

When a workflow waits (approval, *Wait* node, a second workflow) the mapping has to survive the pause, and **you** decide where it is kept.

1. In the first run store `veil_id` and `veil_token` of the *Mapping* output, for example in a database or a data table. The token is encrypted: without your credential nobody can read it.
2. In the later run load the token by `veil_id` and give it to the Restore node as **Mapping** (`{{ $json.veil_token }}`).

AI Data Veil and n8n keep nothing for you. If you set *Mapping Lifetime*, the token stops working after that time.

## Privacy

- **What is sent:** the *Text* goes to AI Data Veil (`https://api.aidataveil.eu`, servers in the EU, or your own server if you changed the Server URL) to find the personal data. Texts are processed in memory and not stored. Long texts are kept encrypted until you fetch them (at most 24 hours). Nothing is used for training.
- **What is not sent:** the mapping, the token and your Mapping Secret stay in n8n. The Restore node makes no network call.
- **Not counted as one request:** the credential test.
- The nodes have no telemetry and no other network calls.
- Each veiled text uses tokens of your AI Data Veil plan.

## Development

```bash
npm install
npm run dev      # starts n8n in Docker with the nodes and rebuilds on changes (needs a current Docker)
npm run lint
npm test         # builds, then runs the tests (no API key needed)
```

`test/mock-api.mjs` is a small stand-in for the API. `test/e2e/run.sh` runs a workflow in a real n8n (installed once into a cache folder) against that mock.

## License

[MIT](LICENSE)
