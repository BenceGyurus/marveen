import { readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, resolve, sep } from 'node:path'

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_MODEL = 'gemini-2.5-flash'
const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024
const DEFAULT_POLL_INTERVAL_MS = 1500
const DEFAULT_POLL_TIMEOUT_MS = 120_000

const STORE_NAME_RE = /^fileSearchStores\/[A-Za-z0-9._-]+$/
const DOCUMENT_NAME_RE = /^fileSearchStores\/[A-Za-z0-9._-]+\/documents\/[A-Za-z0-9._-]+$/
const OPERATION_NAME_RE = /^(?:fileSearchStores\/[A-Za-z0-9._-]+\/)?operations\/[A-Za-z0-9._-]+$/
const MODEL_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

const MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.py': 'text/x-python',
  '.sh': 'text/x-shellscript',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.sql': 'application/sql',
}

export function normalizeStoreName(name) {
  const raw = String(name ?? '').trim()
  if (!raw) throw new Error('storeName is required')
  const normalized = raw.includes('/') ? raw : `fileSearchStores/${raw}`
  if (!STORE_NAME_RE.test(normalized) || normalized.includes('..')) {
    throw new Error(`Invalid fileSearchStore name: ${raw}`)
  }
  return normalized
}

export function normalizeDocumentName(name) {
  const raw = String(name ?? '').trim()
  if (!raw) throw new Error('documentName is required')
  if (!DOCUMENT_NAME_RE.test(raw) || raw.includes('..')) {
    throw new Error(`Invalid document name: ${raw}`)
  }
  return raw
}

export function normalizeOperationName(name) {
  const raw = String(name ?? '').trim()
  if (!raw) throw new Error('operation name is required')
  if (!OPERATION_NAME_RE.test(raw) || raw.includes('..')) {
    throw new Error(`Invalid operation name: ${raw}`)
  }
  return raw
}

export function validateModelName(model) {
  const cleaned = String(model ?? '').trim().replace(/^models\//, '')
  if (!MODEL_NAME_RE.test(cleaned)) {
    throw new Error(`Invalid Gemini model name: ${model}`)
  }
  return cleaned
}

export function detectMimeType(filePath, explicitMimeType) {
  if (explicitMimeType && typeof explicitMimeType === 'string' && explicitMimeType.trim()) {
    return explicitMimeType.trim()
  }
  const ext = extname(filePath).toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

export function parseAllowedDirs(raw) {
  if (!raw || typeof raw !== 'string') return null
  const dirs = raw.split(':').map((d) => d.trim()).filter(Boolean)
  if (dirs.length === 0) return null
  return dirs.map((d) => {
    try {
      return realpathSync(d)
    } catch {
      return resolve(d)
    }
  })
}

export function resolveSafeUploadPath(filePath, allowedDirs = null, maxFileBytes = DEFAULT_MAX_FILE_BYTES) {
  const raw = String(filePath ?? '').trim()
  if (!raw) throw new Error('filePath is required')
  const resolved = realpathSync(raw)
  const st = statSync(resolved)
  if (!st.isFile()) {
    throw new Error(`Upload path is not a regular file: ${raw}`)
  }
  if (st.size > maxFileBytes) {
    throw new Error(`File exceeds max allowed size (${st.size} > ${maxFileBytes} bytes)`)
  }
  if (Array.isArray(allowedDirs) && allowedDirs.length > 0) {
    const inside = allowedDirs.some((dir) => {
      const normalizedRoot = realpathOrResolve(dir)
      const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`
      return resolved === normalizedRoot || resolved.startsWith(prefix)
    })
    if (!inside) {
      throw new Error(`Upload path is outside GEMINI_FILE_SEARCH_ALLOWED_DIRS: ${raw}`)
    }
  }
  return { path: resolved, size: st.size }
}

function realpathOrResolve(dir) {
  try {
    return realpathSync(dir)
  } catch {
    return resolve(dir)
  }
}

function redactSecret(text, secret) {
  if (!secret) return String(text)
  return String(text).split(secret).join('[REDACTED]')
}

function buildMultipartRelatedBody(metadata, fileBytes, mimeType, boundary) {
  const crlf = '\r\n'
  const metaPart = Buffer.from(
    `--${boundary}${crlf}` +
      `Content-Type: application/json; charset=UTF-8${crlf}${crlf}` +
      `${JSON.stringify(metadata)}${crlf}`,
    'utf8',
  )
  const fileHeader = Buffer.from(
    `--${boundary}${crlf}` +
      `Content-Type: ${mimeType}${crlf}${crlf}`,
    'utf8',
  )
  const closing = Buffer.from(`${crlf}--${boundary}--${crlf}`, 'utf8')
  return Buffer.concat([metaPart, fileHeader, fileBytes, closing])
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function extractCitations(responseJson) {
  const candidate = Array.isArray(responseJson?.candidates) ? responseJson.candidates[0] : null
  const chunks = candidate?.groundingMetadata?.groundingChunks
  if (!Array.isArray(chunks)) return []
  return chunks
    .map((chunk) => {
      const ctx = chunk?.retrievedContext
      if (!ctx || typeof ctx !== 'object') return null
      return {
        title: typeof ctx.title === 'string' ? ctx.title : '',
        uri: typeof ctx.uri === 'string' ? ctx.uri : '',
        text: typeof ctx.text === 'string' ? ctx.text : '',
      }
    })
    .filter(Boolean)
}

function extractText(responseJson) {
  const candidate = Array.isArray(responseJson?.candidates) ? responseJson.candidates[0] : null
  const parts = candidate?.content?.parts
  if (!Array.isArray(parts)) return ''
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .filter(Boolean)
    .join('\n')
}

export function createFileSearchClient({
  apiKey,
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  allowedDirs = null,
  defaultModel = DEFAULT_MODEL,
}) {
  const trimmedKey = String(apiKey ?? '').trim()
  if (!trimmedKey) {
    throw new Error('GEMINI_API_KEY (or GOOGLE_API_KEY) is required')
  }
  const normalizedBase = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')

  async function apiRequest(url, options = {}) {
    const headers = {
      'x-goog-api-key': trimmedKey,
      ...(options.headers ?? {}),
    }
    let resp
    try {
      resp = await fetchImpl(url, { ...options, headers, redirect: 'error' })
    } catch (err) {
      throw new Error(`Gemini File Search request failed: ${redactSecret(err?.message ?? err, trimmedKey)}`)
    }
    const rawText = await resp.text()
    let parsed = null
    if (rawText) {
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = null
      }
    }
    if (!resp.ok) {
      const detail = parsed?.error?.message || rawText.slice(0, 300) || `HTTP ${resp.status}`
      throw new Error(`Gemini API HTTP ${resp.status}: ${redactSecret(detail, trimmedKey)}`)
    }
    return parsed ?? {}
  }

  return {
    async listStores({ pageSize, pageToken } = {}) {
      const params = new URLSearchParams()
      if (Number.isInteger(pageSize) && pageSize > 0) params.set('pageSize', String(Math.min(pageSize, 20)))
      if (pageToken) params.set('pageToken', String(pageToken))
      const qs = params.toString()
      return apiRequest(`${normalizedBase}/v1beta/fileSearchStores${qs ? `?${qs}` : ''}`, {
        method: 'GET',
      })
    },

    async createStore({ displayName } = {}) {
      const label = String(displayName ?? '').trim()
      if (!label) throw new Error('displayName is required')
      return apiRequest(`${normalizedBase}/v1beta/fileSearchStores`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ displayName: label }),
      })
    },

    async deleteStore({ storeName, force = false } = {}) {
      const normalized = normalizeStoreName(storeName)
      const qs = force ? '?force=true' : ''
      await apiRequest(`${normalizedBase}/v1beta/${normalized}${qs}`, {
        method: 'DELETE',
      })
      return { deleted: normalized, force: Boolean(force) }
    },

    async listDocuments({ storeName, pageSize, pageToken } = {}) {
      const normalized = normalizeStoreName(storeName)
      const params = new URLSearchParams()
      if (Number.isInteger(pageSize) && pageSize > 0) params.set('pageSize', String(Math.min(pageSize, 20)))
      if (pageToken) params.set('pageToken', String(pageToken))
      const qs = params.toString()
      return apiRequest(`${normalizedBase}/v1beta/${normalized}/documents${qs ? `?${qs}` : ''}`, {
        method: 'GET',
      })
    },

    async deleteDocument({ documentName, force = false } = {}) {
      const normalized = normalizeDocumentName(documentName)
      const qs = force ? '?force=true' : ''
      await apiRequest(`${normalizedBase}/v1beta/${normalized}${qs}`, {
        method: 'DELETE',
      })
      return { deleted: normalized, force: Boolean(force) }
    },

    async uploadFile({
      storeName,
      filePath,
      displayName,
      mimeType,
      chunkingConfig,
      waitForCompletion = true,
      pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
      timeoutMs = DEFAULT_POLL_TIMEOUT_MS,
    } = {}) {
      const normalizedStore = normalizeStoreName(storeName)
      const safeFile = resolveSafeUploadPath(filePath, allowedDirs, maxFileBytes)
      const contentType = detectMimeType(safeFile.path, mimeType)
      const fileBytes = readFileSync(safeFile.path)
      const metadata = {
        displayName: String(displayName ?? '').trim() || basename(safeFile.path),
        ...(chunkingConfig && typeof chunkingConfig === 'object' ? { chunkingConfig } : {}),
      }
      const boundary = `marveen-fs-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
      const body = buildMultipartRelatedBody(metadata, fileBytes, contentType, boundary)
      const operation = await apiRequest(
        `${normalizedBase}/upload/v1beta/${normalizedStore}:uploadToFileSearchStore?uploadType=multipart`,
        {
          method: 'POST',
          headers: {
            'content-type': `multipart/related; boundary=${boundary}`,
          },
          body,
        },
      )

      if (!waitForCompletion || operation?.done === true || !operation?.name) {
        return operation
      }

      const opName = normalizeOperationName(operation.name)
      const deadline = Date.now() + Math.max(0, timeoutMs)
      let current = operation
      while (current?.done !== true) {
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for indexing operation ${opName}`)
        }
        if (pollIntervalMs > 0) await sleep(pollIntervalMs)
        current = await apiRequest(`${normalizedBase}/v1beta/${opName}`, { method: 'GET' })
      }
      if (current?.error) {
        throw new Error(`Indexing failed: ${redactSecret(current.error.message || JSON.stringify(current.error), trimmedKey)}`)
      }
      return current
    },

    async queryStores({
      storeNames,
      query,
      model,
      metadataFilter,
      systemInstruction,
    } = {}) {
      if (!Array.isArray(storeNames) || storeNames.length === 0) {
        throw new Error('storeNames must be a non-empty array')
      }
      const normalizedStores = storeNames.map(normalizeStoreName)
      const prompt = String(query ?? '').trim()
      if (!prompt) throw new Error('query is required')
      const resolvedModel = validateModelName(model || defaultModel)

      const fileSearchTool = {
        fileSearchStoreNames: normalizedStores,
        ...(metadataFilter ? { metadataFilter: String(metadataFilter) } : {}),
      }
      const body = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ fileSearch: fileSearchTool }],
        ...(systemInstruction
          ? { systemInstruction: { parts: [{ text: String(systemInstruction) }] } }
          : {}),
      }
      const data = await apiRequest(
        `${normalizedBase}/v1beta/models/${resolvedModel}:generateContent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      return {
        model: resolvedModel,
        text: extractText(data),
        citations: extractCitations(data),
      }
    },
  }
}
