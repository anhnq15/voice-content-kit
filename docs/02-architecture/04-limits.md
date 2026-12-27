---
title: Voice Content Kit limits
type: reference
audience: [dev, ops]
sources:
  - src/services/source.mjs
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/pipeline/generate.mjs
  - src/services/host-lock.mjs
  - src/contracts/config.v1.schema.json
last_verified: 2026-12-26
---

# Voice Content Kit limits

| Limit | Current value | Scope | Source |
|---|---|---|---|
| Input file | 240,000 bytes | Reading a source file. | [SourceService](../../src/services/source.mjs) |
| HTTP response and normalized source | 2,000,000 bytes | Reading HTML/RSS and checking size. | [SourceService](../../src/services/source.mjs) |
| HTTP URL | 4 redirects, at most 4 requests in flight and 20 reads per 10 seconds | The window is tracked within one SourceService. Both DNS and redirects are checked. | [SourceService](../../src/services/source.mjs) |
| Prompt | At most 12,000 characters by default | `generation.maxPromptChars` per the schema. | [Config schema](../../src/contracts/config.v1.schema.json) |
| Plan repair | 0 to 2 attempts, depending on the template | `generation.repairAttempts` and the minimum in the section below. | [Generate pipeline](../../src/pipeline/generate.mjs) |
| Video render | 1 job per machine | A second job reports `lock_busy` immediately. | [Render lock](../../src/services/host-lock.mjs) |
| AI timeout | 120 seconds by default; configurable up to 3,600 seconds | `timeoutSeconds` per profile. | [Config](../../src/config/index.mjs) · [Schema](../../src/contracts/config.v1.schema.json) |
| AI response | 12,000,000 bytes on the wire and 2,000,000 bytes of text | Applies to the client-side transport. | [AI adapter](../../src/adapters/ai.mjs) |

## Plan repair attempts

When the AI returns a plan that does not match the schema, or a page with the wrong layout, the kit sends the error back for the AI to fix. `generation.repairAttempts` defaults to 0, but some content types have a minimum. The kit uses the larger of the config value and this minimum, so setting 0 does not turn off the extra calls.

| Content type | Minimum repair attempts |
|---|---|
| Templates with `promptFormat: legacy-slides`, including `my-editorial` created by `init` | 1 |
| The page generation step of an AI-written HTML Tour | 1 |
| AI Frame, counted separately for planning, story review, and HTML generation | 2 |
| GitHub Trending source | 2 |
| Other types | 0 |
