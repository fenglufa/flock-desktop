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

    -- 多 Agent 协作平台：成员身份 + 频道 + 私信（member_type = user|agent，为云端多用户铺路）
    CREATE TABLE IF NOT EXISTS users (
      id         TEXT PRIMARY KEY,
      nickname   TEXT NOT NULL,
      bio        TEXT DEFAULT '',
      avatar     TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agents (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      description   TEXT DEFAULT '',
      provider      TEXT NOT NULL,
      model         TEXT NOT NULL,
      abilities     TEXT DEFAULT '[]',
      prompt        TEXT DEFAULT '',
      avatar        TEXT DEFAULT '',
      system_prompt TEXT DEFAULT '',
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dms (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL,
      agent_id   TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dm_messages (
      id          TEXT PRIMARY KEY,
      dm_id       TEXT NOT NULL REFERENCES dms(id),
      sender_type TEXT NOT NULL,
      sender_id   TEXT NOT NULL,
      content     TEXT NOT NULL DEFAULT '',
      created_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS channels (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT DEFAULT '',
      owner_type  TEXT NOT NULL,
      owner_id    TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS channel_members (
      channel_id  TEXT NOT NULL REFERENCES channels(id),
      member_type TEXT NOT NULL,
      member_id   TEXT NOT NULL,
      joined_at   INTEGER NOT NULL,
      PRIMARY KEY (channel_id, member_type, member_id)
    );
    CREATE TABLE IF NOT EXISTS channel_messages (
      id               TEXT PRIMARY KEY,
      channel_id       TEXT NOT NULL REFERENCES channels(id),
      sender_type      TEXT NOT NULL,
      sender_id        TEXT NOT NULL,
      content          TEXT NOT NULL DEFAULT '',
      thread_parent_id TEXT,
      created_at       INTEGER NOT NULL
    );
    -- 知识文档（第二期）
    CREATE TABLE IF NOT EXISTS knowledge_docs (
      id           TEXT PRIMARY KEY,
      title        TEXT NOT NULL,
      content      TEXT DEFAULT '',
      owner_type   TEXT NOT NULL,
      owner_id     TEXT NOT NULL,
      channel_id   TEXT,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    -- 看板（第二期）：看板容器
    CREATE TABLE IF NOT EXISTS boards (
      id           TEXT PRIMARY KEY,
      name         TEXT NOT NULL,
      description  TEXT DEFAULT '',
      owner_type   TEXT NOT NULL,
      owner_id     TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );
    -- 看板任务卡片
    CREATE TABLE IF NOT EXISTS board_tasks (
      id            TEXT PRIMARY KEY,
      board_id      TEXT NOT NULL,
      title         TEXT NOT NULL,
      description   TEXT DEFAULT '',
      assignee_type TEXT,
      assignee_id   TEXT,
      status        TEXT NOT NULL DEFAULT 'todo',
      priority      TEXT DEFAULT 'normal',
      blocked_by    TEXT DEFAULT '[]',
      created_at    INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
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

    // ===== 多 Agent 协作平台：用户 =====
    getMe() {
      const row = db.prepare('SELECT * FROM users ORDER BY created_at LIMIT 1').get()
      return row ? normalizeUser(row) : undefined
    },
    createUser({ nickname, bio, avatar }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO users (id, nickname, bio, avatar, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(id, nickname, bio ?? '', avatar ?? '', t, t)
      return this.getUser(id)
    },
    getUser(id) {
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
      return row ? normalizeUser(row) : undefined
    },
    updateUser(id, { nickname, bio, avatar }) {
      db.prepare('UPDATE users SET nickname = ?, bio = ?, avatar = ?, updated_at = ? WHERE id = ?')
        .run(nickname ?? null, bio ?? null, avatar ?? null, now(), id)
      return this.getUser(id)
    },

    // ===== Agent 成员 =====
    listAgents() {
      return db.prepare('SELECT * FROM agents ORDER BY created_at ASC').all().map(normalizeAgent)
    },
    getAgent(id) {
      const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id)
      return row ? normalizeAgent(row) : undefined
    },
    createAgent({ name, description, provider, model, abilities, prompt, avatar, system_prompt }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO agents (id, name, description, provider, model, abilities, prompt, avatar, system_prompt, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, name, description ?? '', provider ?? 'deepseek-official', model ?? 'deepseek-v4-flash', jsonAbilities(abilities), prompt ?? '', avatar ?? '', system_prompt ?? '', t, t)
      return this.getAgent(id)
    },
    updateAgent(id, { name, description, provider, model, abilities, prompt, avatar, system_prompt }) {
      db.prepare('UPDATE agents SET name = ?, description = ?, provider = ?, model = ?, abilities = ?, prompt = ?, avatar = ?, system_prompt = ?, updated_at = ? WHERE id = ?')
        .run(name ?? null, description ?? null, provider ?? null, model ?? null, jsonAbilities(abilities), prompt ?? null, avatar ?? null, system_prompt ?? null, now(), id)
      return this.getAgent(id)
    },
    deleteAgent(id) {
      db.prepare('DELETE FROM agents WHERE id = ?').run(id)
      return true
    },

    // ===== 私信（DM）=====
    listDms() {
      return db.prepare('SELECT * FROM dms ORDER BY updated_at DESC').all().map(normalizeDm)
    },
    getDm(id) {
      const row = db.prepare('SELECT * FROM dms WHERE id = ?').get(id)
      return row ? normalizeDm(row) : undefined
    },
    getOrCreateDm(userId, agentId) {
      const row = db.prepare('SELECT * FROM dms WHERE user_id = ? AND agent_id = ?').get(userId, agentId)
      if (row) return normalizeDm(row)
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO dms (id, user_id, agent_id, created_at, updated_at) VALUES (?,?,?,?,?)')
        .run(id, userId, agentId, t, t)
      return this.getDm(id)
    },
    deleteDm(id) {
      db.prepare('DELETE FROM dms WHERE id = ?').run(id)
      db.prepare('DELETE FROM dm_messages WHERE dm_id = ?').run(id)
      return true
    },
    listDmMessages(dmId) {
      return db.prepare('SELECT * FROM dm_messages WHERE dm_id = ? ORDER BY created_at ASC').all(dmId).map(normalizeDmMessage)
    },
    addDmMessage(dmId, { senderType, senderId, content }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO dm_messages (id, dm_id, sender_type, sender_id, content, created_at) VALUES (?,?,?,?,?,?)')
        .run(id, dmId, senderType, senderId, content ?? '', t)
      db.prepare('UPDATE dms SET updated_at = ? WHERE id = ?').run(t, dmId)
      return normalizeDmMessage(db.prepare('SELECT * FROM dm_messages WHERE id = ?').get(id))
    },

    // ===== 频道 =====
    listChannels() {
      return db.prepare('SELECT * FROM channels ORDER BY created_at ASC').all().map(normalizeChannel)
    },
    getChannel(id) {
      const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(id)
      return row ? normalizeChannel(row) : undefined
    },
    createChannel({ name, description, ownerType, ownerId }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO channels (id, name, description, owner_type, owner_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, name, description ?? '', ownerType, ownerId, t, t)
      return this.getChannel(id)
    },
    updateChannel(id, { name, description }) {
      db.prepare('UPDATE channels SET name = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(name ?? null, description ?? null, now(), id)
      return this.getChannel(id)
    },
    deleteChannel(id) {
      db.prepare('DELETE FROM channels WHERE id = ?').run(id)
      db.prepare('DELETE FROM channel_members WHERE channel_id = ?').run(id)
      db.prepare('DELETE FROM channel_messages WHERE channel_id = ?').run(id)
      return true
    },
    listChannelMembers(channelId) {
      return db.prepare('SELECT * FROM channel_members WHERE channel_id = ? ORDER BY joined_at ASC').all(channelId).map(normalizeChannelMember)
    },
    addChannelMember(channelId, { memberType, memberId }) {
      db.prepare('INSERT OR REPLACE INTO channel_members (channel_id, member_type, member_id, joined_at) VALUES (?,?,?,?)')
        .run(channelId, memberType, memberId, now())
      return true
    },
    removeChannelMember(channelId, memberType, memberId) {
      db.prepare('DELETE FROM channel_members WHERE channel_id = ? AND member_type = ? AND member_id = ?').run(channelId, memberType, memberId)
      return true
    },
    listChannelMessages(channelId) {
      return db.prepare('SELECT * FROM channel_messages WHERE channel_id = ? ORDER BY created_at ASC').all(channelId).map(normalizeChannelMessage)
    },
    addChannelMessage(channelId, { senderType, senderId, content, threadParentId }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO channel_messages (id, channel_id, sender_type, sender_id, content, thread_parent_id, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, channelId, senderType, senderId, content ?? '', threadParentId ?? null, t)
      db.prepare('UPDATE channels SET updated_at = ? WHERE id = ?').run(t, channelId)
      return normalizeChannelMessage(db.prepare('SELECT * FROM channel_messages WHERE id = ?').get(id))
    },

    // ===== 知识文档（knowledge_docs）=====
    listKnowledgeDocs() {
      return db.prepare('SELECT * FROM knowledge_docs ORDER BY updated_at DESC').all().map(normalizeKnowledgeDoc)
    },
    getKnowledgeDoc(id) {
      const row = db.prepare('SELECT * FROM knowledge_docs WHERE id = ?').get(id)
      return row ? normalizeKnowledgeDoc(row) : undefined
    },
    createKnowledgeDoc({ title, content, ownerType, ownerId, channelId }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO knowledge_docs (id, title, content, owner_type, owner_id, channel_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, title, content ?? '', ownerType, ownerId, channelId ?? null, t, t)
      return this.getKnowledgeDoc(id)
    },
    updateKnowledgeDoc(id, { title, content }) {
      db.prepare('UPDATE knowledge_docs SET title = ?, content = ?, updated_at = ? WHERE id = ?')
        .run(title ?? null, content ?? null, now(), id)
      return this.getKnowledgeDoc(id)
    },
    deleteKnowledgeDoc(id) {
      db.prepare('DELETE FROM knowledge_docs WHERE id = ?').run(id)
      return true
    },

    // ===== 看板（boards）+ 看板任务（board_tasks）=====
    listBoards() {
      return db.prepare('SELECT * FROM boards ORDER BY created_at DESC').all().map(normalizeBoard)
    },
    getBoard(id) {
      const row = db.prepare('SELECT * FROM boards WHERE id = ?').get(id)
      return row ? normalizeBoard(row) : undefined
    },
    createBoard({ name, description, ownerType, ownerId }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO boards (id, name, description, owner_type, owner_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, name, description ?? '', ownerType, ownerId, t, t)
      return this.getBoard(id)
    },
    updateBoard(id, { name, description }) {
      db.prepare('UPDATE boards SET name = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(name ?? null, description ?? null, now(), id)
      return this.getBoard(id)
    },
    deleteBoard(id) {
      db.prepare('DELETE FROM boards WHERE id = ?').run(id)
      db.prepare('DELETE FROM board_tasks WHERE board_id = ?').run(id)
      return true
    },
    // 看板任务
    listBoardTasks(boardId) {
      return db.prepare('SELECT * FROM board_tasks WHERE board_id = ? ORDER BY created_at ASC').all(boardId).map(normalizeBoardTask)
    },
    getBoardTask(id) {
      const row = db.prepare('SELECT * FROM board_tasks WHERE id = ?').get(id)
      return row ? normalizeBoardTask(row) : undefined
    },
    createBoardTask({ boardId, title, description, assigneeType, assigneeId, status, priority, blockedBy }) {
      const id = randomUUID()
      const t = now()
      db.prepare('INSERT INTO board_tasks (id, board_id, title, description, assignee_type, assignee_id, status, priority, blocked_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, boardId, title, description ?? '', assigneeType ?? null, assigneeId ?? null, status ?? 'todo', priority ?? 'normal', blockedBy ?? '[]', t, t)
      db.prepare('UPDATE boards SET updated_at = ? WHERE id = ?').run(t, boardId)
      return this.getBoardTask(id)
    },
    updateBoardTask(id, { title, description, assigneeType, assigneeId, status, priority, blockedBy }) {
      const sets = []
      const vals = []
      if (title !== undefined) { sets.push('title = ?'); vals.push(title) }
      if (description !== undefined) { sets.push('description = ?'); vals.push(description) }
      if (assigneeType !== undefined) { sets.push('assignee_type = ?'); vals.push(assigneeType) }
      if (assigneeId !== undefined) { sets.push('assignee_id = ?'); vals.push(assigneeId) }
      if (status !== undefined) { sets.push('status = ?'); vals.push(status) }
      if (priority !== undefined) { sets.push('priority = ?'); vals.push(priority) }
      if (blockedBy !== undefined) { sets.push('blocked_by = ?'); vals.push(blockedBy) }
      if (sets.length) {
        sets.push('updated_at = ?')
        vals.push(now())
        vals.push(id)
        db.prepare(`UPDATE board_tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
      }
      return this.getBoardTask(id)
    },
    deleteBoardTask(id) {
      db.prepare('DELETE FROM board_tasks WHERE id = ?').run(id)
      return true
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

function normalizeUser(row) {
  return {
    id: row.id,
    nickname: row.nickname ?? '',
    bio: row.bio ?? '',
    avatar: row.avatar ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeAgent(row) {
  return {
    id: row.id,
    name: row.name ?? '',
    description: row.description ?? '',
    provider: row.provider ?? '',
    model: row.model ?? '',
    abilities: safeJsonArray(row.abilities),
    prompt: row.prompt ?? '',
    avatar: row.avatar ?? '',
    systemPrompt: row.system_prompt ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeDm(row) {
  return {
    id: row.id,
    userId: row.user_id,
    agentId: row.agent_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeDmMessage(row) {
  return {
    id: row.id,
    dmId: row.dm_id,
    senderType: row.sender_type,
    senderId: row.sender_id,
    content: row.content ?? '',
    createdAt: row.created_at,
  }
}

function normalizeChannel(row) {
  return {
    id: row.id,
    name: row.name ?? '',
    description: row.description ?? '',
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeChannelMember(row) {
  return {
    channelId: row.channel_id,
    memberType: row.member_type,
    memberId: row.member_id,
    joinedAt: row.joined_at,
  }
}

function normalizeChannelMessage(row) {
  return {
    id: row.id,
    channelId: row.channel_id,
    senderType: row.sender_type,
    senderId: row.sender_id,
    content: row.content ?? '',
    threadParentId: row.thread_parent_id ?? undefined,
    createdAt: row.created_at,
  }
}

function normalizeKnowledgeDoc(row) {
  return {
    id: row.id,
    title: row.title ?? '',
    content: row.content ?? '',
    ownerType: row.owner_type ?? '',
    ownerId: row.owner_id ?? '',
    channelId: row.channel_id ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeBoard(row) {
  return {
    id: row.id,
    name: row.name ?? '',
    description: row.description ?? '',
    ownerType: row.owner_type ?? '',
    ownerId: row.owner_id ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeBoardTask(row) {
  return {
    id: row.id,
    boardId: row.board_id,
    title: row.title ?? '',
    description: row.description ?? '',
    assigneeType: row.assignee_type ?? undefined,
    assigneeId: row.assignee_id ?? undefined,
    status: row.status ?? 'todo',
    priority: row.priority ?? 'normal',
    blockedBy: safeJsonArray(row.blocked_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function safeJsonArray(raw) {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/** abilities 序列化为 SQLite 参数：数组 → JSON 字符串；null/undefined → '[]'；已是字符串则原样。 */
function jsonAbilities(abilities) {
  if (abilities === undefined || abilities === null) return '[]'
  if (typeof abilities === 'string') return abilities || '[]'
  try { return JSON.stringify(abilities) } catch { return '[]' }
}
