/**
 * @flock/dsh-app — flock.sqlite 产品库。
 *
 * 依据：docs/Flock产品需求与技术说明v2.0.md §7。
 * - 路径：`{Flock 用户数据}/flock.sqlite`（不要当 DSH session 主库）。
 *   本进程的 DSH_HOME = `<AppData>/Flock/dsh-home`，其父目录即 Flock 用户数据根，
 *   故默认 db 路径 = dirname(DSH_HOME)/flock.sqlite。可用 FLOCK_DB_PATH 覆盖（测试）。
 * - 引擎：node 内置 `node:sqlite`（Node 22+，本环境 node v24），零额外依赖。
 * - 首期表：conversations / messages（对话闭环）；channels/boards/knowledge 后续再加。
 *
 * DSH session 只存执行痕迹；用户刷新看到的列表以本 SQLite 为准（v2.0 §7）。
 */

import { DatabaseSync } from 'node:sqlite'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

/** 推导 flock.sqlite 路径：FLOCK_DB_PATH 覆盖 > dirname(DSH_HOME)/flock.sqlite。 */
export function defaultDbPath() {
  if (process.env.FLOCK_DB_PATH) return process.env.FLOCK_DB_PATH
  const home = process.env.DSH_HOME || '.'
  return resolve(home, '..', 'flock.sqlite')
}

/** 打开（或新建）flock.sqlite，建表并返回读写辅助。 */
export function openFlockDb(dbPath = defaultDbPath()) {
  const db = new DatabaseSync(dbPath)

  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id            TEXT PRIMARY KEY,
      kind          TEXT NOT NULL DEFAULT 'inbox',   -- inbox | dm | channel
      agent_id      TEXT,
      dsh_session_id TEXT,
      preset_id     TEXT,                            -- agent preset（模式）
      workspace     TEXT,                            -- 会话工作目录（跨工具）
      title         TEXT,
      status        TEXT NOT NULL DEFAULT 'idle',    -- idle | running | error
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id),
      role            TEXT NOT NULL,                 -- user | assistant | system | agent | genui
      content         TEXT NOT NULL DEFAULT '',
      created_at      INTEGER NOT NULL,
      turn            INTEGER                        -- 该消息所属 DSH turn（供前端把子任务内联到对应那一次对话）
    );
  `)
  // 幂等迁移：老库补 preset_id / workspace / turn 列（已存在则忽略）。
  try {
    db.exec('ALTER TABLE conversations ADD COLUMN preset_id TEXT')
  } catch { /* 列已存在 */ }
  try {
    db.exec('ALTER TABLE conversations ADD COLUMN workspace TEXT')
  } catch { /* 列已存在 */ }
  try {
    db.exec('ALTER TABLE messages ADD COLUMN turn INTEGER')
  } catch { /* 列已存在 */ }
  try {
    db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
  } catch { /* 列已存在 */ }

  const now = () => Date.now()

  return {
    /** 最近对话列表（按最后一条消息时间倒序；无消息的空会话回退到创建时间）。 */
    listConversations() {
      const rows = db
        // 按最后一条真实消息时间排序；无消息的空会话回退到其创建时间。
        // 不直接用 updated_at，避免读/运行状态变化导致的顺序抖动。
        .prepare(`
          SELECT c.*, (
            SELECT content FROM messages m
            WHERE m.conversation_id = c.id
            ORDER BY m.created_at DESC, m.rowid DESC
            LIMIT 1
          ) AS last_message
          FROM conversations c
          ORDER BY c.pinned DESC
          , COALESCE(
            (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id),
            c.created_at
          ) DESC
        `)
        .all()
      return rows.map((row) => ({ ...normalizeConversation(row), lastMessage: row.last_message ?? '' }))
    },

    /** 新建会话；kind 默认 inbox，标题为空则用首条消息前 16 字。 */
    createConversation({ kind = 'inbox', agentId, title, presetId, workspace } = {}) {
      const id = randomUUID()
      const t = now()
      db.prepare(
        'INSERT INTO conversations (id, kind, agent_id, preset_id, workspace, title, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      ).run(id, kind, agentId ?? null, presetId ?? null, workspace ?? null, title ?? null, 'idle', t, t)
      return this.getConversation(id)
    },

    /** 取单个会话（无则 undefined）。 */
    getConversation(id) {
      const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)
      return row ? normalizeConversation(row) : undefined
    },

    /** 某会话消息历史（created_at 升序）。 */
    listMessages(conversationId) {
      return db
        .prepare(
          'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC',
        )
        .all(conversationId)
        .map(normalizeMessage)
    },

    /** 追加一条消息，并触摸会话 updated_at。返回新消息。 */
    addMessage(conversationId, { role, content, turn }) {
      const id = randomUUID()
      const t = now()
      db.prepare(
        'INSERT INTO messages (id, conversation_id, role, content, created_at, turn) VALUES (?,?,?,?,?,?)',
      ).run(id, conversationId, role, content ?? '', t, turn ?? null)
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, conversationId)
      return this.getMessage(id)
    },

    /** 绑定该会话对应的 dsh session id（flock-runtime 创建 agent/session 后写回）。 */
    setConversationSessionId(id, dshSessionId) {
      db.prepare('UPDATE conversations SET dsh_session_id = ?, updated_at = ? WHERE id = ?')
        .run(dshSessionId, now(), id)
    },

    /** 更新会话运行状态（idle | running | error）。 */
    setConversationStatus(id, status) {
      db.prepare('UPDATE conversations SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, now(), id)
    },

    /** 重命名会话（发送首条后将默认标题换成消息前缀）。 */
    renameConversation(id, title) {
      db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?')
        .run(title, now(), id)
    },

    /** 更新会话工作目录（跨工具）。 */
    setWorkspace(id, workspace) {
      db.prepare('UPDATE conversations SET workspace = ?, updated_at = ? WHERE id = ?')
        .run(workspace ?? null, now(), id)
    },

    /** 设置会话置顶状态（pinned 1/0）。 */
    setPinned(id, pinned) {
      db.prepare('UPDATE conversations SET pinned = ?, updated_at = ? WHERE id = ?')
        .run(pinned ? 1 : 0, now(), id)
    },

    getMessage(id) {
      return normalizeMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id))
    },

    close() {
      db.close()
    },
  }
}

function normalizeConversation(row) {
  return {
    id: row.id,
    kind: row.kind,
    agentId: row.agent_id ?? undefined,
    dshSessionId: row.dsh_session_id ?? undefined,
    presetId: row.preset_id ?? undefined,
    workspace: row.workspace ?? undefined,
    title: row.title ?? '',
    status: row.status,
    pinned: !!row.pinned,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeMessage(row) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content ?? '',
    createdAt: row.created_at,
    turn: row.turn ?? undefined,
  }
}
