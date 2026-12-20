import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// @ts-expect-error ESM plugin module without declaration file
import { createFileSearchClient, parseAllowedDirs } from '../../plugins/gemini-file-search/client.mjs'

const ROOT = process.cwd()

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('gemini-file-search client', () => {
  it('calls all 7 operations with x-goog-api-key header and never puts the key in URLs', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'marveen-gfs-'))
    const sampleFile = join(tmpDir, 'notes.txt')
    writeFileSync(sampleFile, 'hello managed rag', 'utf8')
    const calls: Array<{ url: string; method: string; headers: Headers; body: unknown }> = []
    let opPollCount = 0

    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)
      calls.push({ url, method, headers, body: init?.body })
      expect(url).not.toContain('secret-key-123')
      expect(headers.get('x-goog-api-key')).toBe('secret-key-123')

      if (method === 'GET' && url.endsWith('/v1beta/fileSearchStores')) {
        return jsonResp({ fileSearchStores: [{ name: 'fileSearchStores/s1', displayName: 'Docs' }] })
      }
      if (method === 'POST' && url.endsWith('/v1beta/fileSearchStores')) {
        return jsonResp({ name: 'fileSearchStores/s1', displayName: 'Docs' })
      }
      if (method === 'DELETE' && url.includes('/v1beta/fileSearchStores/s1?force=true')) {
        return jsonResp({})
      }
      if (method === 'GET' && url.includes('/v1beta/fileSearchStores/s1/documents')) {
        return jsonResp({ documents: [{ name: 'fileSearchStores/s1/documents/d1' }] })
      }
      if (method === 'DELETE' && url.includes('/v1beta/fileSearchStores/s1/documents/d1?force=true')) {
        return jsonResp({})
      }
      if (method === 'POST' && url.includes('/upload/v1beta/fileSearchStores/s1:uploadToFileSearchStore?uploadType=multipart')) {
        return jsonResp({ name: 'fileSearchStores/s1/operations/op1', done: false })
      }
      if (method === 'GET' && url.endsWith('/v1beta/fileSearchStores/s1/operations/op1')) {
        opPollCount++
        return jsonResp({
          name: 'fileSearchStores/s1/operations/op1',
          done: opPollCount >= 1,
          response: { documentName: 'fileSearchStores/s1/documents/d1' },
        })
      }
      if (method === 'POST' && url.endsWith('/v1beta/models/gemini-2.5-flash:generateContent')) {
        return jsonResp({
          candidates: [
            {
              content: { parts: [{ text: 'Found answer.' }] },
              groundingMetadata: {
                groundingChunks: [
                  { retrievedContext: { title: 'notes.txt', uri: 'fileSearchStores/s1/documents/d1', text: 'hello managed rag' } },
                ],
              },
            },
          ],
        })
      }
      return jsonResp({ error: { message: `unexpected ${method} ${url}` } }, 500)
    }

    try {
      const client = createFileSearchClient({
        apiKey: 'secret-key-123',
        fetchImpl,
        allowedDirs: parseAllowedDirs(tmpDir),
      })

      expect((await client.listStores()).fileSearchStores).toHaveLength(1)
      expect((await client.createStore({ displayName: 'Docs' })).name).toBe('fileSearchStores/s1')
      expect((await client.listDocuments({ storeName: 's1' })).documents).toHaveLength(1)

      const op = await client.uploadFile({
        storeName: 'fileSearchStores/s1',
        filePath: sampleFile,
        displayName: 'Notes',
        pollIntervalMs: 0,
      })
      expect(op.done).toBe(true)
      expect(opPollCount).toBe(1)

      const uploadCall = calls.find((c) => c.url.includes(':uploadToFileSearchStore'))!
      expect(uploadCall.headers.get('content-type')).toMatch(/^multipart\/related; boundary=/)
      const rawMultipart = Buffer.from(uploadCall.body as Buffer).toString('utf8')
      expect(rawMultipart).toContain('"displayName":"Notes"')
      expect(rawMultipart).toContain('hello managed rag')

      const qRes = await client.queryStores({ storeNames: ['s1'], query: 'what is inside?' })
      expect(qRes.text).toBe('Found answer.')
      expect(qRes.citations).toEqual([
        { title: 'notes.txt', uri: 'fileSearchStores/s1/documents/d1', text: 'hello managed rag' },
      ])

      expect(await client.deleteDocument({ documentName: 'fileSearchStores/s1/documents/d1', force: true })).toEqual({
        deleted: 'fileSearchStores/s1/documents/d1',
        force: true,
      })
      expect(await client.deleteStore({ storeName: 's1', force: true })).toEqual({
        deleted: 'fileSearchStores/s1',
        force: true,
      })
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects traversal store/document names, disallowed dirs, oversize files, and redacts API key', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'marveen-gfs-sec-'))
    const allowedDir = join(tmpDir, 'allowed')
    const outsideFile = join(tmpDir, 'outside.txt')
    const bigFile = join(tmpDir, 'big.bin')
    writeFileSync(outsideFile, 'outside', 'utf8')
    writeFileSync(bigFile, '1234567890', 'utf8')

    try {
      const client = createFileSearchClient({
        apiKey: 'top-secret-key',
        allowedDirs: [allowedDir],
        maxFileBytes: 5,
        fetchImpl: async () => {
          throw new Error('leak top-secret-key')
        },
      })

      await expect(client.listDocuments({ storeName: '../other' })).rejects.toThrow(/Invalid fileSearchStore name/)
      await expect(client.deleteDocument({ documentName: 'fileSearchStores/s1/documents/../../x' })).rejects.toThrow(/Invalid document name/)
      await expect(client.uploadFile({ storeName: 's1', filePath: outsideFile })).rejects.toThrow(/exceeds max allowed size/)

      const sizeClient = createFileSearchClient({
        apiKey: 'top-secret-key',
        allowedDirs: [allowedDir],
        fetchImpl: async () => jsonResp({}),
      })
      await expect(sizeClient.uploadFile({ storeName: 's1', filePath: outsideFile })).rejects.toThrow(/outside GEMINI_FILE_SEARCH_ALLOWED_DIRS/)
      await expect(client.listStores()).rejects.not.toThrow(/top-secret-key/)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('gemini-file-search stdio MCP server and catalog', () => {
  it('lists all 7 tools and returns isError when API key is missing', async () => {
    const child = spawn(process.execPath, [join(ROOT, 'plugins/gemini-file-search/server.mjs')], {
      env: { ...process.env, GEMINI_API_KEY: '', GOOGLE_API_KEY: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const replies = new Map<number, Record<string, unknown>>()
    let buf = ''
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const msg = JSON.parse(line) as { id?: number }
        if (typeof msg.id === 'number') replies.set(msg.id, msg as Record<string, unknown>)
      }
    })

    const waitForId = async (id: number) => {
      const deadline = Date.now() + 8000
      while (!replies.has(id)) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for JSON-RPC response id=${id}`)
        await new Promise((r) => setTimeout(r, 20))
      }
      return replies.get(id)!
    }

    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      }) + '\n')
      const initReply = await waitForId(1)
      expect((initReply.result as { serverInfo?: { name?: string } })?.serverInfo?.name).toBe('gemini-file-search')

      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n')
      const listReply = await waitForId(2)
      const toolNames = ((listReply.result as { tools?: Array<{ name: string }> })?.tools ?? []).map((t) => t.name)
      expect(toolNames).toEqual([
        'file_search_list_stores',
        'file_search_create_store',
        'file_search_delete_store',
        'file_search_upload_file',
        'file_search_list_documents',
        'file_search_delete_document',
        'file_search_query',
      ])

      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'file_search_list_stores', arguments: {} },
      }) + '\n')
      const callReply = await waitForId(3)
      const callResult = callReply.result as { isError?: boolean; content?: Array<{ text?: string }> }
      expect(callResult.isError).toBe(true)
      expect(callResult.content?.[0]?.text).toContain('GEMINI_API_KEY')
    } finally {
      child.kill('SIGTERM')
    }
  })

  it('registers gemini-file-search in mcp-catalog.json pointing to executable run.sh', () => {
    const catalog = JSON.parse(readFileSync(join(ROOT, 'mcp-catalog.json'), 'utf8')) as Array<{
      id: string
      command?: string
      args?: string[]
      authType?: string
    }>
    const entry = catalog.find((c) => c.id === 'gemini-file-search')
    expect(entry).toBeDefined()
    expect(entry?.command).toBe('bash')
    expect(entry?.args).toEqual(['plugins/gemini-file-search/run.sh'])
    expect(entry?.authType).toBe('apikey')
    accessSync(join(ROOT, 'plugins/gemini-file-search/run.sh'), constants.X_OK)
    accessSync(join(ROOT, 'plugins/gemini-file-search/server.mjs'), constants.X_OK)
  })
})
