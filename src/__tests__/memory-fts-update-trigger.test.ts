import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDb, initDatabase, searchMemories } from '../db.js'

it('upgrades the broad FTS update trigger without reindexing maintenance writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-fts-update-'))
  const path = join(dir, 'memory.db')
  try {
    initDatabase(path)
    getDb().exec(`
      DROP TRIGGER memories_au;
      CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, keywords) VALUES('delete', old.id, old.content, old.keywords);
        INSERT INTO memories_fts(rowid, content, keywords) VALUES (new.id, new.content, new.keywords);
      END;
      INSERT INTO memories (chat_id, content, sector, created_at, accessed_at, keywords)
        VALUES ('test', 'firstmarker', 'semantic', 1, 1, 'keywordmarker');
    `)
    const id = searchMemories('keywordmarker')[0].id
    initDatabase(path)
    const db = getDb()
    const changes = () => db.prepare('SELECT total_changes()').pluck().get() as number
    const before = changes()
    db.prepare('UPDATE memories SET accessed_at = 2, embedding = ? WHERE id = ?').run(Buffer.from([0, 0, 128, 63]), id)
    expect(changes() - before).toBe(1)
    const same = changes()
    db.prepare('UPDATE memories SET content = content, keywords = keywords WHERE id = ?').run(id)
    expect(changes() - same).toBe(1)
    expect(searchMemories('keywordmarker')[0].id).toBe(id)

    db.prepare('UPDATE memories SET content = ?, keywords = NULL WHERE id = ?').run('secondmarker', id)
    expect(searchMemories('firstmarker')).toEqual([])
    expect(searchMemories('keywordmarker')).toEqual([])
    expect(searchMemories('secondmarker')[0].id).toBe(id)
    db.prepare('UPDATE memories SET rowid = 100 WHERE id = ?').run(id)
    expect(searchMemories('secondmarker')[0].id).toBe(100)
    db.prepare('DELETE FROM memories WHERE id = 100').run()
    expect(searchMemories('secondmarker')).toEqual([])
  } finally {
    getDb().close()
    rmSync(dir, { recursive: true, force: true })
  }
})
