# Gemini File Search MCP Connector

Optional local stdio MCP server wrapping the Gemini API File Search REST endpoints (`v1beta`). It stays inactive until configured with an API key.

## Environment variables

- `GEMINI_API_KEY` (or `GOOGLE_API_KEY`): required for all calls, sent only via the `x-goog-api-key` header.
- `GEMINI_FILE_SEARCH_ALLOWED_DIRS`: optional colon-separated allowlist restricting which local directories `file_search_upload_file` may read from.
- `GEMINI_FILE_SEARCH_MODEL`: optional default model for `file_search_query` (defaults to `gemini-2.5-flash`).

## Tools

- `file_search_list_stores`
- `file_search_create_store`
- `file_search_delete_store`
- `file_search_upload_file`
- `file_search_list_documents`
- `file_search_delete_document`
- `file_search_query`

## Limits & pricing notes

- Max individual file size enforced locally and by Gemini File Search: **100 MB**.
- Storage and query-time embeddings are free in Gemini File Search; initial document indexing is billed per indexed token (see current Gemini API pricing).
- Files uploaded via File Search persist until explicitly deleted.
