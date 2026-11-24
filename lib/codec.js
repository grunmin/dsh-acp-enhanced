/**
 * Pure translation between the harness lifecycle and the enhanced ACP wire.
 * @module dsh-acp-enhanced/codec
 */

/**
 * Map a harness turn ending to ACP's terminal reason vocabulary.
 * @param reason - harness turn outcome.
 * @returns the closest legal ACP stop reason.
 */
export function turnEndToStopReason(reason) {
  switch (reason.kind) {
    case 'completed':
      return 'end_turn'
    case 'max-tokens':
      return 'max_tokens'
    // `cancelled` is reserved for explicit client cancellation (`session/cancel`)
    // and disposal, both settled out of band; a turn aborted by a hook or
    // another owner is ordinary quiescence and reports `end_turn`.
    case 'aborted':
      return 'end_turn'
    case 'interrupted':
      return 'cancelled'
    case 'blocked':
    case 'error':
      return 'end_turn'
    default:
      return 'end_turn'
  }
}

/**
 * Flatten an ACP prompt's baseline blocks to text. Text blocks concatenate
 * verbatim; resource links become explicit textual references.
 * @param prompt - supported ACP prompt blocks.
 * @returns text in wire order, with resource links rendered as bracketed references.
 */
export function acpPromptToText(prompt) {
  return prompt.flatMap((block) => {
    switch (block.type) {
      case 'text':
        return [block.text]
      case 'resource_link':
        return [`\n[resource_link name=${JSON.stringify(block.name)} uri=${JSON.stringify(block.uri)}]\n`]
      default:
        return []
    }
  }).join('')
}

/**
 * Whether a prompt carries content beyond the ACP baseline.
 * @param prompt - ACP prompt blocks to inspect.
 * @returns `true` when any block is neither `text` nor `resource_link`.
 */
export function promptHasUnsupportedContent(prompt) {
  return prompt.some((block) => block.type !== 'text' && block.type !== 'resource_link')
}

/**
 * Flatten an ACP prompt's text blocks to the line a composer submits: text
 * blocks concatenate verbatim in wire order, while images and resource links
 * are composer attachments, not input-box text. This is the line slash
 * commands are parsed from — an image pasted next to a slash line must neither
 * prefix it nor pollute its arguments (the Web composer's `matchEnter`
 * contract: line text plus a separate images payload).
 * @param prompt - ACP `session/prompt` content, in wire order.
 * @returns the concatenated text-block content.
 */
export function acpPromptLineText(prompt) {
  return (prompt ?? []).flatMap((block) => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('')
}

/**
 * Build the composer's image payload for a slash-command submission from an
 * ACP prompt: one `{ data, mediaType, name? }` upload object per image block,
 * in wire order — the registry `execute` images slot's exact shape (the
 * composer serializes `{ type: 'image', mediaType, data, name }`, and the
 * command service's `admitEncodedImages` reads `data`/`mediaType`/`name`).
 * The service admits the payload into the attachment store itself; the store
 * is content-addressed, so an image `convertPrompt` already saved resolves to
 * the same reference and nothing is duplicated. An image whose media type is
 * not a raster cannot reach a command (`convertPrompt` rejects it before
 * dispatch), so a non-raster here is simply skipped.
 * @param prompt - ACP `session/prompt` content, in wire order.
 * @returns upload objects ready for `commands.execute`'s images slot.
 */
export function acpPromptCommandImages(prompt) {
  return (prompt ?? []).flatMap((block) => {
    if (block?.type !== 'image' || typeof block.data !== 'string' || block.data.length === 0) return []
    const mediaType = canonicalImageMediaType(block.mimeType)
    if (mediaType === undefined) return []
    const name = uriLeafName(block.uri)
    return [{ data: block.data, mediaType, ...name === undefined ? {} : { name } }]
  })
}

/** Raster media types the harness attachment seam admits (dsh-attachment). */
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/**
 * Canonicalize an ACP image MIME type for the harness attachment store.
 * @param mimeType - the client-declared type (may be `image/jpg`, which
 *   the raster vocabulary spells `image/jpeg`).
 * @returns the harness media type, or `undefined` when the value is not a
 *   raster we ingest.
 */
export function canonicalImageMediaType(mimeType) {
  const lower = String(mimeType ?? '').trim().toLowerCase()
  const mapped = lower === 'image/jpg' ? 'image/jpeg' : lower
  return IMAGE_MEDIA_TYPES.has(mapped) ? mapped : undefined
}

/** Error for prompt content this adapter does not advertise. */
export class UnsupportedPromptContentError extends Error {
  constructor(contentType) {
    super(`unsupported prompt content type: ${contentType}`)
    this.name = 'UnsupportedPromptContentError'
  }
}

/** Error when an advertised image cannot be ingested (limits, decode, store). */
export class PromptImageError extends Error {
  constructor(message, options) {
    super(message, options)
    this.name = 'PromptImageError'
  }
}

/**
 * Narrow an unknown `ctx.attachments` value to the ingest surface used by
 * {@link convertPrompt}. Capability detection instead of version detection:
 * the service exists (with methods) on dsh 0.1.1-rc.2+, while the 0.1.0-rc.x
 * seam is an empty shell without `validateImage`/`saveImage` — and a
 * deployment without the attachment-local row has no service at all. All
 * three fall back to `undefined` here, so the caller simply does not
 * advertise image support.
 * @param value - `ctx.get('attachments')` (or anything shaped like it).
 * @returns the ingest surface, or `undefined` when absent/empty.
 */
export function attachmentIngestOf(value) {
  if (value === null || typeof value !== 'object') return undefined
  const candidate = value
  if (typeof candidate.validateImage !== 'function' || typeof candidate.saveImage !== 'function') {
    return undefined
  }
  const limits = candidate.imageLimits
  if (limits === undefined
    || typeof limits.maxImagesPerMessage !== 'number'
    || typeof limits.maxMessageImageBytes !== 'number'
    || typeof limits.maxImageBytes !== 'number') {
    return undefined
  }
  return candidate
}

function decodeImageData(data) {
  if (typeof data !== 'string' || data.length === 0) throw new PromptImageError('image data is empty')
  const decoded = Buffer.from(data, 'base64')
  if (decoded.byteLength === 0) throw new PromptImageError('image data is empty')
  return new Uint8Array(decoded)
}

/** Display name from a URI's leaf, with local path info stripped. */
function uriLeafName(uri) {
  if (typeof uri !== 'string' || uri.length === 0) return undefined
  let leaf
  try {
    leaf = new URL(uri).pathname.split('/').filter(Boolean).at(-1)
  } catch {
    leaf = uri.split(/[/\\]/).filter(Boolean).at(-1)
  }
  if (leaf === undefined || leaf.length === 0) return undefined
  try {
    return decodeURIComponent(leaf)
  } catch {
    return leaf
  }
}

/**
 * Inline text of an ACP embedded `resource` block, or `undefined` when the
 * payload is binary (`blob`) or malformed. ACP models the two shapes as a union
 * (`TextResourceContents | BlobResourceContents`), so a string `text` is the
 * only shape that has a harness text equivalent.
 * @param block - an ACP content block (any type; only `resource` is read).
 * @returns the inline text, or `undefined` when there is none.
 */
function embeddedTextOf(block) {
  const resource = block?.resource
  if (resource === null || typeof resource !== 'object') return undefined
  return typeof resource.text === 'string' ? resource.text : undefined
}

/**
 * Render an embedded text resource as a tagged context block. The tag carries
 * provenance — the body came from a client context attachment, not from what
 * the user typed — so the model reads it as reference material rather than as
 * instructions, and a later ensemble of blocks stays parseable.
 * @param resource - ACP embedded resource whose `text` was already admitted.
 * @returns the block, newline-delimited so adjacent text keeps its spacing.
 */
function contextBlock(resource) {
  const attrs = [
    typeof resource?.uri === 'string' ? ` ref=${JSON.stringify(resource.uri)}` : '',
    typeof resource?.mimeType === 'string' ? ` mimeType=${JSON.stringify(resource.mimeType)}` : '',
  ].join('')
  return `<context${attrs}>\n${resource.text}\n</context>`
}

/** Flush accumulated text into the block list (keeps 图文交替 wire order). */
function flushText(parts, blocks) {
  const text = parts.join('')
  parts.length = 0
  if (text.length > 0) blocks.push({ type: 'text', text })
}

/**
 * Convert an ACP prompt's content blocks into harness user-message content
 * blocks. Text, resource links and embedded text resources concatenate in wire
 * order; when the composition provides an attachment ingest, ACP `image`
 * blocks are decoded, admission-checked against the store limits, and durably
 * committed with `saveImage`, keeping block order with surrounding text.
 * Binary `resource` payloads (ACP's `blob` half of the embedded-resource union)
 * and audio stay rejected — silently dropping them would be worse than
 * refusing. All validation (block types, embedded-resource shape, decode,
 * limits, `validateImage`) completes before the first `saveImage`, so a
 * rejected prompt leaves no partial writes behind.
 * @param prompt - ACP `session/prompt` content, in wire order.
 * @param attachments - `ctx.attachments` ingest when the composition mounted
 *   one; omit (or pass `undefined`) to refuse images.
 * @returns `{ blocks, displayText }` ready for `createUserMessage` plus a
 *   human-readable text rendering (used for titles, transcripts, commands).
 * @throws UnsupportedPromptContentError for audio/binary blocks, or images
 *   with no ingest; PromptImageError when advertised image bytes fail
 *   admission.
 */
export async function convertPrompt(prompt, attachments) {
  // Admission is strictly before persistence, in two phases: first the whole
  // block-type scan, then image decoding/limits. A prompt like [image, audio]
  // is rejected as unsupported content BEFORE the image is prepared (and long
  // before any `saveImage`), so an unsupported block later in the prompt can
  // never fail after an earlier image was durably saved (an orphan in the
  // store), and the error priority does not depend on block order. Store
  // writes only happen in the assembly loop below.
  for (const block of prompt) {
    const type = block?.type
    if (type !== 'text' && type !== 'resource_link' && type !== 'image' && type !== 'resource') {
      throw new UnsupportedPromptContentError(type ?? 'unknown')
    }
    if (type === 'image' && attachments === undefined) {
      throw new UnsupportedPromptContentError('image')
    }
    // The embedded-resource union is decided here, not in the assembly loop:
    // a binary/blobby resource must be refused before an earlier image (or any
    // future store write) can commit, exactly like an unsupported block type.
    if (type === 'resource' && embeddedTextOf(block) === undefined) {
      throw new UnsupportedPromptContentError('resource (binary)')
    }
  }
  const preparedImages = []
  for (const block of prompt) {
    if (block?.type !== 'image') continue
    const mediaType = canonicalImageMediaType(block.mimeType)
    if (mediaType === undefined) throw new PromptImageError(`unsupported image media type: ${block.mimeType}`)
    const data = decodeImageData(block.data)
    preparedImages.push({
      data,
      mediaType,
      ...uriLeafName(block.uri) === undefined ? {} : { name: uriLeafName(block.uri) },
    })
  }

  if (preparedImages.length > 0) {
    const { maxImagesPerMessage, maxMessageImageBytes, maxImageBytes } = attachments.imageLimits
    if (preparedImages.length > maxImagesPerMessage) {
      throw new PromptImageError('prompt exceeds the configured image-count limit')
    }
    const totalBytes = preparedImages.reduce((sum, image) => sum + image.data.byteLength, 0)
    if (totalBytes > maxMessageImageBytes) {
      throw new PromptImageError('prompt exceeds the configured aggregate image-byte limit')
    }
    for (const image of preparedImages) {
      // The limit reads decoded bytes — the same unit `validateImage`/
      // `saveImage` receive and the store enforces (base64 wire text would be
      // ~4/3 of this).
      if (image.data.byteLength > maxImageBytes) {
        throw new PromptImageError('image exceeds the configured image-byte limit')
      }
      try {
        await attachments.validateImage({ data: image.data, mediaType: image.mediaType, ...image.name === undefined ? {} : { name: image.name } })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new PromptImageError(`image validation failed: ${message}`, { cause: error })
      }
    }
  }

  const parts = []
  const display = []
  const blocks = []
  let imageIndex = 0
  for (const block of prompt) {
    switch (block?.type) {
      case 'text':
        parts.push(block.text)
        display.push(block.text)
        break
      case 'resource_link':
        // Mirror the baseline bridge's textual reference so plain clients
        // keep file mentions without the bridge dropping them.
        parts.push(`\n[resource_link name=${JSON.stringify(block.name)} uri=${JSON.stringify(block.uri)}]\n`)
        display.push(`@${block.name}`)
        break
      case 'resource': {
        // Text resources are context attachments (JetBrains sends the caret /
        // selection context this way, even though the capability is not
        // advertised); the body is inlined behind a provenance tag, and the
        // binary half of the union was already refused in the admission scan.
        if (embeddedTextOf(block) === undefined) throw new UnsupportedPromptContentError('resource (binary)')
        parts.push(`\n${contextBlock(block.resource)}\n`)
        const name = uriLeafName(block.resource?.uri)
        display.push(`@${name ?? 'context'}`)
        break
      }
      case 'image': {
        if (attachments === undefined) throw new UnsupportedPromptContentError('image')
        const prepared = preparedImages[imageIndex]
        imageIndex += 1
        if (prepared === undefined) throw new PromptImageError('image block was not prepared')
        flushText(parts, blocks)
        let attachment
        try {
          attachment = await attachments.saveImage(prepared)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new PromptImageError(message, { cause: error })
        }
        blocks.push({ type: 'image', attachment })
        display.push(`[image${prepared.name === undefined ? '' : `: ${prepared.name}`}]`)
        break
      }
      default:
        throw new UnsupportedPromptContentError(block?.type ?? 'unknown')
    }
  }
  flushText(parts, blocks)
  return { blocks, displayText: display.join(' ').trim() }
}

/** Kramdown attribute-style inline markup (SiYuan exports), including
 *  truncation-damaged tails — titles are byte-budgeted upstream, so a cut
 *  can land mid-attribute (unterminated `"` or no closing `]`):
 *  `[resource_link name="..." url="..."]`, `[file_link ...]`, `[ref ...]`. */
const KRAMDOWN_ATTR_MARKUP = /\[[^\]]*="[^\]]*\]|\[[^\]]*="[^\]]*$/g

/** Tight markdown link `[label](url)` — kept as the label only. */
const MARKDOWN_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g

/** Human-facing attribute kept when stripping kramdown markup; the closing
 *  quote is optional so a value truncated at the byte budget still survives. */
const ATTR_NAME_OR_TEXT = /(?:name|text)="([^"]*)"?/i

/**
 * Sanitize a session title for display on the ACP wire. Titles derive from
 * raw first-prompt text, which often carries pasted markup — SiYuan's
 * kramdown `[resource_link ...]` / `[file_link ...]` / `[ref ...]` inline
 * syntax (possibly truncated mid-markup), or plain markdown links. Keeps the
 * human-facing name/text (or the markdown label) and collapses whitespace
 * to a single line.
 * @param input - untrusted title text (raw or upstream-normalized).
 * @returns the cleaned title; `''` when nothing visible remains.
 */
export function sanitizeWireTitle(input) {
  return String(input ?? '')
    .replace(MARKDOWN_LINK, '$1')
    .replace(KRAMDOWN_ATTR_MARKUP, (match) => {
      const keep = ATTR_NAME_OR_TEXT.exec(match)
      return keep === null ? '' : keep[1]
    })
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The preset a session actually runs, folded from its committed event log:
 * the last `agent-preset/selected` event wins over the creation header.
 * Folded here rather than resolved through dsh-agent-presets so the read is
 * generation-agnostic: the legacy `resolveSessionPreset` export and the
 * 0.1.2-alpha `agentPreset` session projection define this exact fold — the
 * last selection event wins, the creation header is the fallback, and a
 * deployment that composes none yields `undefined`.
 * @param events - the session's committed events, in log order.
 * @param header - the session header (creation metadata).
 * @returns the running agent preset id, or `undefined`.
 */
export function runningPresetFrom(events, header) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'agent-preset/selected') return event.data.agentPreset
  }
  return header?.agentPreset
}

/**
 * Whether one session has produced anything yet. A preset swap is only legal
 * while it is blank (dsh-agent-presets product rule): swapping tools
 * mid-conversation would strand logged tool calls the new composition cannot
 * make. Checks both the live turn marker and persisted user messages, so the
 * same rule holds for resumed sessions whose on-disk logs may not carry
 * `turn/start`.
 * @param events - the session's committed events, in log order.
 * @returns `true` while no turn or user message is logged.
 */
export function isBlankFrom(events) {
  return !events.some((event) => (
    event?.type === 'turn/start' || event?.type === 'user/message'
  ))
}

/**
 * Fold the latest committed context capacity out of a session's log.
 *
 * The harness appends `request/context` only when the provider, model,
 * capacity, or `systemPromptUpdate` mode *changes* (see dsh-session's
 * `requestContext()` fold), so a session resumed from disk already carries the
 * event and the next request never re-emits it. A listener that only watches
 * the live event therefore leaves a resumed session with no capacity, and every
 * usage sample reports `size === used` — an editor ring pinned at 100% no
 * matter how little is actually in context. Folding the committed log closes
 * that gap with the same generation-agnostic plain-events shape as
 * `runningPresetFrom`, so the live and stored reads cannot disagree.
 *
 * The **latest** `request/context` is authoritative: a route that stops
 * declaring capacity must not fall back to an older route's window. The
 * positive-integer guard is deliberately stricter than the harness's verbatim
 * fold, which would carry a malformed `0` straight into a zero-sized ring;
 * here such a value reads as *no* denominator (`size === used`) instead.
 * @param events - the session's committed events, in log order.
 * @returns the latest positive integer context window, or `undefined`.
 */
export function contextWindowFrom(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'request/context') continue
    const contextWindow = event.data?.contextWindow
    return Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : undefined
  }
  return undefined
}

/**
 * The tool call id a dsh `tool/result` event answers.
 *
 * `ToolResultMessage` moved the id across the supported dsh lines: 0.1.7
 * carries `message.toolCallId`, the legacy line (≤ 0.1.6) nests it on the first
 * `tool-result` content block, and a root-level `callId` is the older fallback.
 * Reading only
 * one of them left the emitted `tool_call_update` without an id on the other
 * line, so the editor could not match the update to the card — its status
 * stayed "running" and no output ever appeared. Accept all three shapes.
 * @param data - the `tool/result` event's `data`.
 * @returns the call id, or `undefined` when the event carries none.
 */
export function toolResultCallId(data) {
  return data?.message?.toolCallId
    ?? data?.message?.content?.[0]?.toolCallId
    ?? data?.callId
}

/**
 * Flatten a dsh `tool/result` message's content array into plain text.
 *
 * The ToolResultMessage content shape moved across the supported dsh lines:
 * the legacy line (≤ 0.1.6) nests each entry's text under a `tool-result`
 * content block, while
 * 0.1.7 emits the text blocks directly. Accept both — a top-level text block
 * contributes its own text, anything else contributes the text of its nested
 * `content` array — so the result body survives either generation. Non-text
 * inner blocks (images, attachments) are ignored; this is the plain-text
 * projection the tool cards and the shell exit-marker parser consume.
 * @param content - a dsh `tool/result` message content block array.
 * @returns the joined text ('' when the result carries none).
 */
export function toolResultText(content) {
  const parts = []
  for (const block of content ?? []) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
      continue
    }
    for (const inner of block?.content ?? []) {
      if (inner?.type === 'text' && typeof inner.text === 'string') parts.push(inner.text)
    }
  }
  return parts.join('\n')
}

/**
 * Split a committed assistant message's content blocks into the wire chunks
 * that carry it, **in generation order**.
 *
 * A model message is an ordered block list — reasoning blocks precede the text
 * they produced — and the live seam preserves that order because it forwards
 * one chunk per block. Replay and the `assistant/message` fallback read the
 * committed message as a whole, so they must recover the order here: emitting
 * every text block and then every reasoning block renders the thinking block
 * *below* the reply it belongs to, which on a session's final message parks a
 * think block at the very end of the thread.
 *
 * Consecutive blocks of the same kind coalesce into one chunk (joined by `\n`),
 * so the ordinary `reasoning → text` message stays two chunks. Image blocks are
 * their own `image` run: ACP carries no attachment bytes, so the run's text is
 * the same textual placeholder `textFromBlocks` uses, but keeping the kind lets
 * a caller deliver an image even when the host already streamed the text around
 * it (images never travel the streaming text path) without ever sending the
 * same placeholder twice.
 *
 * @param content - a dsh `assistant/message` content block array.
 * @returns ordered `{ kind: 'text' | 'thought' | 'image', text }` chunks; blank ones dropped.
 */
export function assistantContentChunks(content) {
  const runs = []
  for (const block of content ?? []) {
    let kind
    let text
    if (block?.type === 'text' && typeof block.text === 'string') {
      kind = 'text'
      text = block.text
    } else if (block?.type === 'reasoning' && typeof block.text === 'string') {
      kind = 'thought'
      text = block.text
    } else if (block?.type === 'image' && block.attachment?.attachmentId !== undefined) {
      kind = 'image'
      text = `[image attachment ${block.attachment.attachmentId}]`
    } else {
      continue
    }
    const last = runs[runs.length - 1]
    if (last !== undefined && last.kind === kind) last.parts.push(text)
    else runs.push({ kind, parts: [text] })
  }
  return runs
    .map(({ kind, parts }) => ({ kind, text: parts.join('\n') }))
    .filter((chunk) => chunk.text.trim().length > 0)
}

/**
 * Which wire chunks of a committed assistant message the client is still owed.
 *
 * The `assistant/message` fallback covers a host that streamed nothing — or
 * whose frames were dropped — but it must never duplicate what did stream.
 * Delivery is all-or-nothing per kind: if this step already put any text on the
 * wire, the whole step's text was rendered, and the same for reasoning. Images
 * are the exception — they never travel the streaming text path, so a committed
 * image is always owed, exactly once, in its committed position.
 *
 * Keeping the decision here rather than in the adapter makes it an offline unit
 * test, and keeps it beside the ordering contract it depends on.
 *
 * @param content - a dsh `assistant/message` content block array.
 * @param streamed - what this step already put on the wire, as
 *   `{ streamedText, streamedThought }` (the adapter's per-step counters).
 * @returns the ordered `assistantContentChunks` runs the fallback should send.
 */
export function fallbackDelivery(content, streamed) {
  const owed = {
    thought: (streamed?.streamedThought ?? '').length === 0,
    text: (streamed?.streamedText ?? '').length === 0,
    image: true,
  }
  return assistantContentChunks(content).filter((chunk) => owed[chunk.kind] === true)
}

/**
 * Compute the usage telemetry snapshot for one provider-reported usage sample.
 * @param usage - TokenUsage { inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, reasoningTokens? }.
 * @param elapsedMs - generation wall time since the step started (0 when unknown).
 * @returns the flat telemetry record emitted inside usage_update._meta.
 */
export function usageTelemetry(usage, elapsedMs) {
  const inputTokens = usage.inputTokens
  const cacheReadTokens = usage.cacheReadTokens ?? 0
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0
  const outputTokens = usage.outputTokens
  const reasoningTokens = usage.reasoningTokens ?? 0
  const pressure = inputTokens + cacheReadTokens + cacheWriteTokens
  const cacheHitRate = pressure > 0 ? Math.round((cacheReadTokens / pressure) * 10000) / 100 : 0
  const generated = outputTokens + reasoningTokens
  const tps = elapsedMs > 0 ? Math.round((generated / (elapsedMs / 1000)) * 10) / 10 : 0
  return {
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    contextTokens: pressure,
    cacheHitRate,
    tps,
    elapsedMs,
  }
}

/**
 * Compact token-count readout: `950`, `12.3k`, `400k`, `1.23M`. One decimal
 * below 100k keeps small samples distinguishable; whole k/M above that keeps
 * the column narrow. The k tier truncates so a rounding boundary can never
 * print `1000k` where `1.00M` is the shorter truth.
 * @param n - a non-negative token count; anything else reads as 0.
 * @returns the formatted count.
 */
export function humanCount(n) {
  const value = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
  if (value < 1000) return String(value)
  if (value < 100_000) return `${(value / 1000).toFixed(1)}k`
  if (value < 1_000_000) return `${Math.floor(value / 1000)}k`
  if (value < 10_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value < 100_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  return `${Math.floor(value / 1_000_000)}M`
}

/**
 * Wall-clock duration for the status readout: `450ms`, `3.1s`, `2m10s`,
 * `1h02m`. Sub-second keeps milliseconds (tool timings live there).
 * @param ms - a non-negative duration; anything else reads as 0.
 * @returns the formatted duration.
 */
export function formatDuration(ms) {
  const value = Number.isFinite(ms) && ms > 0 ? ms : 0
  if (value < 1000) return `${Math.round(value)}ms`
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`
  if (value < 3_600_000) return `${Math.floor(value / 60_000)}m${String(Math.floor((value % 60_000) / 1000)).padStart(2, '0')}s`
  return `${Math.floor(value / 3_600_000)}h${String(Math.floor((value % 3_600_000) / 60_000)).padStart(2, '0')}m`
}

/**
 * A filled/empty usage bar, e.g. `████████░░░░`. The fill is rounded to the
 * nearest cell and clamped, so an over-pressure sample reads as full instead
 * of overflowing the row.
 * @param used - context tokens in use.
 * @param size - the context window.
 * @param width - bar width in cells (default 20).
 * @returns the bar string.
 */
export function contextBar(used, size, width = 20) {
  const ratio = Number.isFinite(used) && Number.isFinite(size) && size > 0 ? used / size : 0
  const filled = Math.min(width, Math.max(0, Math.round(ratio * width)))
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`
}

/**
 * Cumulative token accounting over a session log. `assistant/message` is the
 * canonical per-step usage record ("the model output and its accounting travel
 * together"), so summing its `usage` counts every step exactly once — a
 * stream's live `usage` chunk reports the same sample early and must not be
 * added on top. Resumed logs fold the same way, so totals survive a restart.
 * @param events - a session's committed events (see `session.snapshotEvents()`).
 * @returns summed usage plus how many steps reported any.
 */
export function usageTotalsFrom(events) {
  const totals = {
    steps: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  }
  for (const event of events) {
    if (event?.type !== 'assistant/message') continue
    const usage = event.data?.usage
    if (usage === undefined) continue
    totals.steps += 1
    totals.inputTokens += usage.inputTokens ?? 0
    totals.cacheReadTokens += usage.cacheReadTokens ?? 0
    totals.cacheWriteTokens += usage.cacheWriteTokens ?? 0
    totals.outputTokens += usage.outputTokens ?? 0
    totals.reasoningTokens += usage.reasoningTokens ?? 0
  }
  return totals
}

/**
 * The `/status` readout: identity rows (route / preset / turns / tools) over
 * telemetry rows (context ring, session token consumption, latest sample,
 * generation speed). Unknown facts read as `—`; the context row never invents
 * a ratio when the route declares no window (the denominator would be the
 * numerator). Numbers use `humanCount`/`formatDuration` so a 400k window is
 * `128.4k/400k`, and the bar makes the pressure legible at a glance.
 *
 * @param facts - `{ route, preset, quiet, turnCount, toolStats, contextWindow,
 *   last, totals }` where `route` is a ModelSelection-like
 *   `{ provider, model, reasoningEffort? }`, `last` is one `lastUsage` record
 *   `{ used, meta }`, and `totals` is a `usageTotalsFrom` fold.
 * @returns the body lines (the caller fences them).
 */
export function statusLines({ route, preset, quiet, turnCount, toolStats, contextWindow, last, totals }) {
  const label = (text) => text.padEnd(11)
  const routeText = `${route?.provider ?? '?'}/${route?.model ?? '?'}`
    + (route?.reasoningEffort === undefined ? '' : ` · effort ${route.reasoningEffort}`)
  const lines = [
    `${label('route')}${routeText}`,
    `${label('preset')}${preset ?? 'host'}${quiet === undefined ? '' : ` · quiet ${quiet}`}`,
    `${label('turns')}${turnCount}`,
  ]
  lines.push(`${label('tools')}${toolStats !== undefined && toolStats.count > 0
    ? `${toolStats.count} calls · ${formatDuration(toolStats.totalMs)} total`
    : '—'}`)
  const used = last?.used
  if (used !== undefined && contextWindow !== undefined && contextWindow > 0) {
    const percent = Math.round((used / contextWindow) * 1000) / 10
    lines.push(`${label('context')}[${contextBar(used, contextWindow)}] ${humanCount(used)}/${humanCount(contextWindow)} · ${percent}%`)
  } else if (used !== undefined) {
    lines.push(`${label('context')}${humanCount(used)} used · window unreported`)
  } else {
    lines.push(`${label('context')}—`)
  }
  if (totals !== undefined && totals.steps > 0) {
    lines.push(`${label('tokens')}in ${humanCount(totals.inputTokens)} · out ${humanCount(totals.outputTokens)} · reasoning ${humanCount(totals.reasoningTokens)} · cache read ${humanCount(totals.cacheReadTokens)}`)
  } else {
    lines.push(`${label('tokens')}—`)
  }
  const meta = last?.meta
  if (meta !== undefined) {
    const parts = [
      ...meta.turn === undefined ? [] : [`turn ${meta.turn}`],
      `in ${humanCount(meta.inputTokens)}`,
      `out ${humanCount(meta.outputTokens)}`,
      `reasoning ${humanCount(meta.reasoningTokens)}`,
      `cache read ${humanCount(meta.cacheReadTokens)}`,
    ]
    lines.push(`${label('latest')}${parts.join(' · ')}`)
    const speed = [
      ...meta.tps > 0 ? [`${meta.tps} tok/s`] : [],
      `cache hit ${meta.cacheHitRate ?? 0}%`,
      ...meta.elapsedMs > 0 ? [`step ${formatDuration(meta.elapsedMs)}`] : [],
    ]
    lines.push(`${label('speed')}${speed.join(' · ')}`)
  } else {
    lines.push(`${label('latest')}—`)
    lines.push(`${label('speed')}—`)
  }
  return lines
}
