#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createFileSearchClient, parseAllowedDirs } from './client.mjs'

const TOOL_DEFINITIONS = [
  {
    name: 'file_search_list_stores',
    description: 'Lists Gemini File Search stores available to the configured API key.',
    annotations: { title: 'List File Search Stores', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        pageSize: { type: 'integer', minimum: 1, maximum: 20, description: 'Optional page size (max 20).' },
        pageToken: { type: 'string', description: 'Optional pagination token.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'file_search_create_store',
    description: 'Creates a persistent Gemini File Search store for managed RAG document indexing.',
    annotations: { title: 'Create File Search Store', destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        displayName: { type: 'string', description: 'Human-readable store display name.' },
      },
      required: ['displayName'],
      additionalProperties: false,
    },
  },
  {
    name: 'file_search_delete_store',
    description: 'Deletes a Gemini File Search store. Set force=true to delete non-empty stores.',
    annotations: { title: 'Delete File Search Store', destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        storeName: { type: 'string', description: 'Store resource name (fileSearchStores/<id>) or bare ID.' },
        force: { type: 'boolean', description: 'Force deletion even if the store contains documents.' },
      },
      required: ['storeName'],
      additionalProperties: false,
    },
  },
  {
    name: 'file_search_upload_file',
    description: 'Uploads and indexes a local file into a Gemini File Search store (max 100 MB).',
    annotations: { title: 'Upload File to Search Store', destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        storeName: { type: 'string', description: 'Target store resource name or ID.' },
        filePath: { type: 'string', description: 'Absolute path to the local file to upload.' },
        displayName: { type: 'string', description: 'Optional document display name.' },
        mimeType: { type: 'string', description: 'Optional explicit MIME type override.' },
        chunkingConfig: { type: 'object', description: 'Optional Gemini chunkingConfig object.' },
        waitForCompletion: { type: 'boolean', description: 'Poll until indexing completes (default true).' },
      },
      required: ['storeName', 'filePath'],
      additionalProperties: false,
    },
  },
  {
    name: 'file_search_list_documents',
    description: 'Lists indexed documents inside a Gemini File Search store.',
    annotations: { title: 'List Search Store Documents', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        storeName: { type: 'string', description: 'Store resource name or ID.' },
        pageSize: { type: 'integer', minimum: 1, maximum: 20, description: 'Optional page size (max 20).' },
        pageToken: { type: 'string', description: 'Optional pagination token.' },
      },
      required: ['storeName'],
      additionalProperties: false,
    },
  },
  {
    name: 'file_search_delete_document',
    description: 'Deletes a document from a Gemini File Search store.',
    annotations: { title: 'Delete Search Store Document', destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        documentName: {
          type: 'string',
          description: 'Full resource name (fileSearchStores/<storeId>/documents/<docId>).',
        },
        force: { type: 'boolean', description: 'Force deletion of associated chunks.' },
      },
      required: ['documentName'],
      additionalProperties: false,
    },
  },
  {
    name: 'file_search_query',
    description: 'Queries one or more Gemini File Search stores and returns grounded text plus citations.',
    annotations: { title: 'Query File Search Stores', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        storeNames: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'List of store resource names or IDs to search.',
        },
        query: { type: 'string', description: 'Natural-language question to answer from the stores.' },
        model: { type: 'string', description: 'Optional Gemini model ID (default gemini-2.5-flash).' },
        metadataFilter: { type: 'string', description: 'Optional AIP-160 metadata filter string.' },
        systemInstruction: { type: 'string', description: 'Optional system instruction override.' },
      },
      required: ['storeNames', 'query'],
      additionalProperties: false,
    },
  },
]

function getClient() {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim()
  const allowedDirs = parseAllowedDirs(process.env.GEMINI_FILE_SEARCH_ALLOWED_DIRS)
  const defaultModel = (process.env.GEMINI_FILE_SEARCH_MODEL || '').trim() || undefined
  return createFileSearchClient({ apiKey, allowedDirs, defaultModel })
}

async function handleToolCall(request) {
  const name = request?.params?.name
  const args = request?.params?.arguments ?? {}
  try {
    const client = getClient()
    let result
    switch (name) {
      case 'file_search_list_stores':
        result = await client.listStores(args)
        break
      case 'file_search_create_store':
        result = await client.createStore(args)
        break
      case 'file_search_delete_store':
        result = await client.deleteStore(args)
        break
      case 'file_search_upload_file':
        result = await client.uploadFile(args)
        break
      case 'file_search_list_documents':
        result = await client.listDocuments(args)
        break
      case 'file_search_delete_document':
        result = await client.deleteDocument(args)
        break
      case 'file_search_query':
        result = await client.queryStores(args)
        break
      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        }
    }
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    }
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
    }
  }
}

process.on('unhandledRejection', (err) => {
  process.stderr.write(`[gemini-file-search] unhandled rejection: ${err}\n`)
})

serveStdio(() => {
  const mcp = new Server(
    { name: 'gemini-file-search', version: '0.1.0' },
    { capabilities: { tools: {} } },
  )
  mcp.setRequestHandler('tools/list', async () => ({ tools: TOOL_DEFINITIONS }))
  mcp.setRequestHandler('tools/call', handleToolCall)
  return mcp
})
