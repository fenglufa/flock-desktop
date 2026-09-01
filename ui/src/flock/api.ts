// Flock UI 到 Flock Server（/flock/v1）的客户端。
// 基址 = DSH 端口（runtime.dshBaseUrl）；SSE 用 fetch + ReadableStream 解析（POST 不能走 EventSource）。

import { useRuntimeStatus, fetchStatus } from "../runtime";

export interface Conversation {
  id: string;
  kind: "inbox" | "dm" | "channel";
  agentId?: string;
  dshSessionId?: string;
  presetId?: string;
  workspace?: string;
  title: string;
  status: "idle" | "running" | "error";
  /** 该会话最后一条消息内容（用于会话列表摘要）。 */
  lastMessage?: string;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FlockMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system" | "agent";
  content: string;
  createdAt: number;
  turn?: number;
}

/** 过程步骤事件（Agent“干活”），供前端步骤条渲染。 */
export type ProcEvent =
  | { type: "tool/call"; step?: number; name?: string; callId?: string; status: "running" }
  | { type: "tool/result"; callId?: string; step?: number; status: "done"; ok?: boolean }
  | { type: "step/start"; step?: number; turn?: number }
  | { type: "request/context"; step?: number; hasContent?: boolean; bytes?: number }
  | { type: "command/run"; commandId?: string; name?: string; status: "running" }
  | { type: "command/done"; commandId?: string; status: "done"; ok?: boolean }
  | { type: "compaction/start"; compactionId?: string; turn?: number; status: "running" }
  | { type: "compaction/end"; compactionId?: string; status: "done"; error?: boolean }
  | { type: "llm/retry"; retry?: number; delayMs?: number }
  | { type: "todo/write"; todos?: { content: string; status: string }[] };

/** SSE 事件帧（后端 /flock/v1 SSE 契约）。 */
export type StreamEvent =
  | { type: "message_start"; conversationId: string; userMessageId: string }
  | { type: "delta"; conversationId: string; text: string }
  | { type: "proc"; conversationId: string; proc: ProcEvent }
  | { type: "assistant_message"; conversationId: string; text: string; turn?: number }
  | { type: "message_end"; conversationId: string }
  | { type: "run_status"; conversationId: string; status: "idle" | "running" | "error" }
  | { type: "error"; message: string; conversationId?: string };

/**
 * 每次调用前刷新 runtime_status 拿最新 DSH 端口，避免 dsh 重启换端口后前端
 * 仍用旧的 dshBaseUrl（否则会连 3080/旧端口失败）。仅 settle 时读取。
 */
async function baseUrl(): Promise<string> {
  try {
    await fetchStatus();
  } catch {
    /* 刷新失败沿用已有值 */
  }
  const status = useRuntimeStatus();
  const base = status.dshBaseUrl;
  return (base && base.replace(/\/$/, "")) || "http://127.0.0.1:3080";
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${await baseUrl()}${url}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  if (!res.ok) throw new Error(`flock api ${res.status}: ${await res.text()}`);
  return (await res.json()) as T;
}

export function listConversations(): Promise<{ ok: boolean; conversations: Conversation[] }> {
  return json("/flock/v1/conversations");
}

export function createConversation(body?: {
  kind?: string;
  agentId?: string;
  title?: string;
  presetId?: string;
  workspace?: string;
}): Promise<{ ok: boolean; conversation: Conversation }> {
  return json("/flock/v1/conversations", {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
}

export function renameConversation(
  conversationId: string,
  title: string,
): Promise<{ ok: boolean; conversationId: string; title: string }> {
  return json(`/flock/v1/conversations/${conversationId}/rename`, {
    method: "POST",
    body: JSON.stringify({ title }),
  });
}

export function abortConversation(
  conversationId: string,
): Promise<{ ok: boolean; conversationId: string; aborted: boolean }> {
  return json(`/flock/v1/conversations/${conversationId}/abort`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function setConversationWorkspace(
  conversationId: string,
  workspace: string,
): Promise<{ ok: boolean; conversationId: string; workspace: string }> {
  return json(`/flock/v1/conversations/${conversationId}/workspace`, {
    method: "POST",
    body: JSON.stringify({ workspace }),
  });
}

export function setConversationPinned(
  conversationId: string,
  pinned: boolean,
): Promise<{ ok: boolean; conversationId: string; pinned: boolean }> {
  return json(`/flock/v1/conversations/${conversationId}/pin`, {
    method: "POST",
    body: JSON.stringify({ pinned }),
  });
}

export function listMessages(
  conversationId: string,
): Promise<{ ok: boolean; conversationId: string; messages: FlockMessage[] }> {
  return json(`/flock/v1/conversations/${conversationId}/messages`);
}

/** POST 消息并以 SSE 流式拿回复。onEvent 收到 message_start/delta/message_end/run_status/error。 */
// 每个会话各自的流式中止控制器：不同会话可同时流式，互不 abort 其它会话的连接。
const streamingAborts = new Map<string, AbortController>();
/** 中止指定会话的流式回复（前端“停止”按钮）。 */
export function stopMessageStream(conversationId: string, why = "stop") {
  const c = streamingAborts.get(conversationId);
  if (c) {
    console.warn(`[flock] abort stream conv=${conversationId} why=${why}\n`, new Error("abort trace").stack);
    c.abort();
  }
}
export async function sendMessageStreaming(
  conversationId: string,
  content: string,
  onEvent: (ev: StreamEvent) => void,
): Promise<void> {
  // 同一会话重复发送时先中止上一次（不影响其它会话）。
  streamingAborts.get(conversationId)?.abort();
  const ctrl = new AbortController();
  streamingAborts.set(conversationId, ctrl);
  const res = await fetch(`${await baseUrl()}/flock/v1/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({ content }),
    signal: ctrl.signal,
  });
  if (!res.ok) throw new Error(`flock stream ${res.status}: ${await res.text()}`);
  const reader = res.body?.getReader();
  if (!reader) {
    onEvent({ type: "error", message: "no response body" });
    return;
  }
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      if (ctrl.signal.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const line = frame
          .split("\n")
          .find((l) => l.startsWith("data:"));
        if (!line) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        try {
          onEvent(JSON.parse(data) as StreamEvent);
        } catch {
          /* 忽略解析失败的帧 */
        }
      }
    }
  } finally {
    reader.releaseLock();
    // 本次发送结束，移除该会话的 ctrl，避免下次发送复用已 abort / 已结束的 AbortController。
    if (streamingAborts.get(conversationId) === ctrl) streamingAborts.delete(conversationId);
  }
}

// ── 模型 / 权限 / 配置（B2）───────────────────────────────────────────────

export interface ModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface FlockConfig {
  model: ModelSelection;
  permission: string;
  presets: string[];
}

export interface ModelCatalog {
  providers: string[];
  models: { provider: string; id: string; name: string }[];
  reasoningEfforts: string[];
}

export function fetchConfig(): Promise<{ ok: boolean; config: FlockConfig }> {
  return json("/flock/v1/config");
}

export function fetchCatalog(): Promise<{ ok: boolean; catalog: ModelCatalog }> {
  return json("/flock/v1/catalog/model");
}

export interface AgentPresetInfo {
  id: string;
  name: string;
  description: string;
}

export function fetchPresets(): Promise<{ ok: boolean; presets: AgentPresetInfo[] }> {
  return json("/flock/v1/catalog/presets");
}

export interface AgentWorkspaceInfo {
  id: string;
  title: string;
  path: string;
}

export function fetchWorkspaces(): Promise<{ ok: boolean; workspaces: AgentWorkspaceInfo[] }> {
  return json("/flock/v1/catalog/workspaces");
}

export interface FsEntry {
  name: string;
  kind: "file" | "folder";
  path: string;
}

export function fetchDir(dir: string): Promise<{ ok: boolean; dir: string; items: FsEntry[] }> {
  return json(`/flock/v1/fs/list?dir=${encodeURIComponent(dir)}`);
}

/** 把附件（base64）上传落盘到会话工作区，返回服务器路径。 */
export function uploadAttachment(
  conversationId: string,
  name: string,
  data: string,
): Promise<{ ok: boolean; path: string; name: string }> {
  return json(`/flock/v1/uploads`, {
    method: "POST",
    body: JSON.stringify({ conversationId, name, data }),
  });
}

export interface FlockCommand {
  name: string;
  description: string;
}

export function fetchCommands(
  conversationId: string,
): Promise<{ ok: boolean; conversationId: string; commands: FlockCommand[] }> {
  return json(`/flock/v1/session/${conversationId}/commands`);
}

export interface SkillInfo {
  id: string;
  name: string;
  description?: string;
}

export function fetchSkills(): Promise<{ ok: boolean; skills: SkillInfo[] }> {
  return json("/flock/v1/catalog/skills");
}

/** 子 Agent（subagent）行：稳定 session id、durable label、mode（一次性/可续）、活动态、是否有后代。 */
export interface SubagentInfo {
  id: string;
  label: string;
  mode: "one-shot" | "continuable";
  activity: "running" | "inactive";
  hasChildren: boolean;
  /** 派生该子任务的父会话 turn（供前端内联到对应那一次对话）；未知则不设。 */
  turn?: number;
}

export function fetchSubagents(
  conversationId: string,
): Promise<{ ok: boolean; conversationId: string; subagents: SubagentInfo[] }> {
  return json(`/flock/v1/conversations/${conversationId}/subagents`);
}

/** 子 Agent 会话轨迹块：思考 / 文本输出 / 工具调用（含工具结果）。 */
export type SubagentTrajectory = {
  kind: "reasoning" | "text" | "tool";
  type: string;
  text?: string;
  name?: string;
  arguments?: string;
  callId?: string;
  error?: boolean;
  time?: number;
};

export function fetchSubagentTrajectory(
  conversationId: string,
  subagentId: string,
): Promise<{ ok: boolean; conversationId: string; subagentId: string; trajectory: SubagentTrajectory[] }> {
  return json(`/flock/v1/conversations/${conversationId}/subagents/${subagentId}/trajectory`);
}

export interface PendingApproval {
  id: string;
  toolName: string;
  reason?: string;
  callId?: string | null;
  agentId?: string | null;
  /** 该审批所属的 Flock 会话 id（用于按会话展示，避免串扰）。 */
  conversationId?: string | null;
}

export function fetchPendingApprovals(): Promise<{ ok: boolean; approvals: PendingApproval[] }> {
  return json("/flock/v1/approvals");
}

export function decideApproval(
  approvalId: string,
  decision: "allow-once" | "reject",
): Promise<{ ok: boolean; approvalId: string }> {
  return json(`/flock/v1/approvals/${approvalId}`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

// —— Agent 询问用户做决策（ask_user_question）——
export interface UserQuestion {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
}
export interface PendingQuestion {
  id: string;
  conversationId?: string | null;
  questions: UserQuestion[];
}
export interface QuestionAnswerItem {
  id: string;
  selected: string[];
  custom?: string;
}
export function fetchPendingQuestions(): Promise<{ ok: boolean; questions: PendingQuestion[] }> {
  return json("/flock/v1/user-questions");
}
export function submitQuestionAnswers(
  questionId: string,
  answers: QuestionAnswerItem[],
): Promise<{ ok: boolean; questionId: string }> {
  return json(`/flock/v1/user-questions/${questionId}`, {
    method: "POST",
    body: JSON.stringify({ answers }),
  });
}

export function fetchSessionModel(
  conversationId: string,
): Promise<{ ok: boolean; conversationId: string; model: ModelSelection }> {
  return json(`/flock/v1/session/${conversationId}/model`);
}

export function selectSessionModel(
  conversationId: string,
  selection: ModelSelection,
): Promise<{ ok: boolean; conversationId: string; model: ModelSelection }> {
  return json(`/flock/v1/session/${conversationId}/model`, {
    method: "POST",
    body: JSON.stringify(selection),
  });
}

export function fetchSessionPermission(
  conversationId: string,
): Promise<{ ok: boolean; conversationId: string; permission: string | null }> {
  return json(`/flock/v1/session/${conversationId}/permission`);
}

export function setSessionPermission(
  conversationId: string,
  preset: string,
): Promise<{ ok: boolean; conversationId: string; permission: string }> {
  return json(`/flock/v1/session/${conversationId}/permission`, {
    method: "POST",
    body: JSON.stringify({ preset }),
  });
}

// —— 设置 Settings（设置页，/flock/v1/settings*）——
export interface SettingsCapabilities {
  settings: boolean;
  credentials: boolean;
  permissionPresets: boolean;
  agentPresets: boolean;
}
export function fetchSettingsCapabilities(): Promise<{ ok: boolean; capabilities: SettingsCapabilities }> {
  return json("/flock/v1/settings/capabilities");
}

export interface AgentPresetOption {
  id: string;
  name: string;
  description?: string;
}
export interface SettingsGeneral {
  permission: {
    available: boolean;
    options: string[];
    value?: string;
  };
  agentPresets: {
    available: boolean;
    options: AgentPresetOption[];
    value?: string;
  };
  theme: { available: boolean };
}
export function fetchSettingsGeneral(): Promise<{ ok: boolean; general: SettingsGeneral }> {
  return json("/flock/v1/settings/general");
}
export function saveDefaultPermission(value: string): Promise<{ ok: boolean; value: string }> {
  return json("/flock/v1/settings/general/permission", {
    method: "PUT",
    body: JSON.stringify({ value }),
  });
}
export function saveDefaultAgentPreset(value: string): Promise<{ ok: boolean; value: string }> {
  return json("/flock/v1/settings/general/agent-preset", {
    method: "PUT",
    body: JSON.stringify({ value }),
  });
}
export function fetchSettingsDocument(): Promise<{ ok: boolean; path?: string }> {
  return json("/flock/v1/settings/general/document");
}

// —— 模型设置 Models（/flock/v1/settings/models*）——
export interface ModelProviderInfo {
  provider: string;
  displayName: string;
  settingsNs: string | null;
  apiKeyRef: string | null;
  apiKeyConfigured: boolean;
  baseURL?: string;
  api?: string;
  models?: { id: string; name?: string }[];
}
export function fetchSettingsModels(): Promise<{ ok: boolean; providers: ModelProviderInfo[] }> {
  return json("/flock/v1/settings/models");
}
export function saveApiKey(ref: string, value: string): Promise<{ ok: boolean; ref: string }> {
  return json("/flock/v1/settings/models/api-key", {
    method: "PUT",
    body: JSON.stringify({ ref, value }),
  });
}

// —— 模型管理：添加提供方 / 添加自定义 / 删除 ——
export interface CatalogProvider {
  provider: string;
  displayName: string;
}
export function fetchModelsCatalog(): Promise<{ ok: boolean; providers: CatalogProvider[] }> {
  return json("/flock/v1/settings/models/catalog");
}
export function addModelProvider(provider: string, apiKey: string): Promise<{ ok: boolean; provider: string }> {
  return json("/flock/v1/settings/models/add", {
    method: "POST",
    body: JSON.stringify({ provider, apiKey }),
  });
}
export interface CustomProviderPayload {
  provider: string;
  displayName: string;
  baseURL: string;
  api: string;
  apiKey: string;
  models: string[];
}
export function addCustomModelProvider(p: CustomProviderPayload): Promise<{ ok: boolean; provider: string }> {
  return json("/flock/v1/settings/models/custom", {
    method: "POST",
    body: JSON.stringify(p),
  });
}
export function deleteModelProvider(provider: string): Promise<{ ok: boolean; provider: string }> {
  return json(`/flock/v1/settings/models/${provider}`, {
    method: "DELETE",
    body: JSON.stringify({}),
  });
}
export function updateModelProvider(
  provider: string,
  p: {
    displayName?: string;
    baseURL?: string;
    api?: string;
    apiKey?: string;
    models?: string[];
  },
): Promise<{ ok: boolean; provider: string }> {
  return json(`/flock/v1/settings/models/${provider}`, {
    method: "PUT",
    body: JSON.stringify(p),
  });
}
export interface DiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
}
export function discoverModelModels(p: {
  baseURL: string;
  apiKey: string;
  api: string;
}): Promise<{ ok: boolean; models: DiscoveredModel[] }> {
  return json("/flock/v1/settings/models/discover", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

// —— 插件设置 Plugins（/flock/v1/settings/plugins）——
export interface PluginEntryInfo {
  entryId: string;
  moduleName: string;
  enabled: boolean;
  fiberPhase?: string | null;
}
export function fetchSettingsPlugins(): Promise<{
  ok: boolean;
  available: boolean;
  entries: PluginEntryInfo[];
}> {
  return json("/flock/v1/settings/plugins");
}

// —— Agent 预设设置（/flock/v1/settings/agent-presets）——
export interface AgentPresetRosterItem {
  id: string;
  name: string;
  description: string;
  trust: "system" | "user";
  broken: boolean;
}
export function fetchSettingsAgentPresets(): Promise<{
  ok: boolean;
  available: boolean;
  presets: AgentPresetRosterItem[];
}> {
  return json("/flock/v1/settings/agent-presets");
}
export function duplicatePreset(
  from: string,
  to: string,
  name?: string,
): Promise<{ ok: boolean; id: string }> {
  return json(`/flock/v1/settings/agent-presets/${from}/duplicate`, {
    method: "POST",
    body: JSON.stringify({ to, name }),
  });
}
export function deletePreset(id: string): Promise<{ ok: boolean; id: string }> {
  return json(`/flock/v1/settings/agent-presets/${id}`, {
    method: "DELETE",
    body: JSON.stringify({}),
  });
}

// —— 多 Agent 协作平台：Agent 成员（/flock/v1/agents）——
/** Agent 成员（一级身份）：持久 id/name/模型/提示词，可加入频道、被 @ 定向派发、私信。 */
export interface AgentInfo {
  id: string;
  name: string;
  description: string;
  provider: string;
  model: string;
  /** 能力/技能标签（数组）。 */
  abilities: string[];
  /** 用户自由编辑的提示词（身份说明）。 */
  prompt: string;
  avatar: string;
  systemPrompt: string;
  createdAt: number;
  updatedAt: number;
}

export function fetchAgents(): Promise<{ ok: boolean; agents: AgentInfo[] }> {
  return json("/flock/v1/agents");
}
export function createAgent(body: {
  name: string;
  description?: string;
  provider?: string;
  model?: string;
  abilities?: string[];
  prompt?: string;
  avatar?: string;
  systemPrompt?: string;
}): Promise<{ ok: boolean; agent: AgentInfo }> {
  return json("/flock/v1/agents", { method: "POST", body: JSON.stringify(body) });
}
export function updateAgent(
  id: string,
  body: Partial<{
    name: string;
    description: string;
    provider: string;
    model: string;
    abilities: string[];
    prompt: string;
    avatar: string;
    systemPrompt: string;
  }>,
): Promise<{ ok: boolean; agent: AgentInfo }> {
  return json(`/flock/v1/agents/${id}`, { method: "PUT", body: JSON.stringify(body) });
}
export function deleteAgent(id: string): Promise<{ ok: boolean; deleted: string }> {
  return json(`/flock/v1/agents/${id}`, { method: "DELETE", body: JSON.stringify({}) });
}

// —— 多 Agent 协作平台：频道（/flock/v1/channels）——
export interface ChannelMember {
  memberType: "user" | "agent";
  memberId: string;
  joinedAt: number;
}
export interface ChannelInfo {
  id: string;
  name: string;
  description: string;
  ownerType: string;
  ownerId: string;
  createdAt: number;
  updatedAt: number;
}
export interface ChannelMessage {
  id: string;
  channelId: string;
  senderType: string;
  senderId: string;
  content: string;
  threadParentId?: string;
  createdAt: number;
}
export function fetchChannels(): Promise<{ ok: boolean; channels: ChannelInfo[] }> {
  return json("/flock/v1/channels");
}
export function createChannel(body: {
  name: string;
  description?: string;
}): Promise<{ ok: boolean; channel: ChannelInfo }> {
  return json("/flock/v1/channels", { method: "POST", body: JSON.stringify(body) });
}
export function updateChannel(
  id: string,
  body: Partial<{ name: string; description: string }>,
): Promise<{ ok: boolean; channel: ChannelInfo }> {
  return json(`/flock/v1/channels/${id}`, { method: "PUT", body: JSON.stringify(body) });
}
export function deleteChannel(id: string): Promise<{ ok: boolean; deleted: string }> {
  return json(`/flock/v1/channels/${id}`, { method: "DELETE", body: JSON.stringify({}) });
}
export function fetchChannelDetail(id: string): Promise<{
  ok: boolean;
  channel: ChannelInfo;
  members: ChannelMember[];
}> {
  return json(`/flock/v1/channels/${id}`);
}
export function fetchChannelMessages(id: string): Promise<{
  ok: boolean;
  channelId: string;
  messages: ChannelMessage[];
}> {
  return json(`/flock/v1/channels/${id}/messages`);
}
export function postChannelMessage(
  id: string,
  body: { senderType?: string; senderId?: string; content: string; threadParentId?: string },
): Promise<{ ok: boolean; message: ChannelMessage }> {
  return json(`/flock/v1/channels/${id}/messages`, { method: "POST", body: JSON.stringify(body) });
}
export function addChannelMember(
  id: string,
  body: { memberType: string; memberId: string },
): Promise<{ ok: boolean; channelId: string }> {
  return json(`/flock/v1/channels/${id}/members`, { method: "POST", body: JSON.stringify(body) });
}
export function removeChannelMember(
  id: string,
  body: { memberType: string; memberId: string },
): Promise<{ ok: boolean; channelId: string }> {
  return json(`/flock/v1/channels/${id}/members`, { method: "DELETE", body: JSON.stringify(body) });
}

// —— 多 Agent 协作平台：私信（/flock/v1/dms）——
export interface DmInfo {
  id: string;
  userId: string;
  agentId: string;
  createdAt: number;
  updatedAt: number;
}
export interface DmMessage {
  id: string;
  dmId: string;
  senderType: string;
  senderId: string;
  content: string;
  createdAt: number;
}
export function fetchDms(): Promise<{ ok: boolean; dms: DmInfo[] }> {
  return json("/flock/v1/dms");
}
export function createDm(body: { agentId: string }): Promise<{ ok: boolean; dm: DmInfo }> {
  return json("/flock/v1/dms", { method: "POST", body: JSON.stringify(body) });
}
export function deleteDm(id: string): Promise<{ ok: boolean; deleted: string }> {
  return json(`/flock/v1/dms/${id}`, { method: "DELETE", body: JSON.stringify({}) });
}
export function fetchDmMessages(id: string): Promise<{
  ok: boolean;
  dmId: string;
  messages: DmMessage[];
}> {
  return json(`/flock/v1/dms/${id}/messages`);
}
export function postDmMessage(
  id: string,
  body: { senderType?: string; senderId?: string; content: string },
): Promise<{ ok: boolean; message: DmMessage }> {
  return json(`/flock/v1/dms/${id}/messages`, { method: "POST", body: JSON.stringify(body) });
}

// —— 多 Agent 协作平台：当前用户（/flock/v1/users）——
export interface UserInfo {
  id: string;
  nickname: string;
  bio: string;
  /** 头像：可存 emoji（如 "😀"）或图片 URL；空则前端渲染昵称首字。 */
  avatar: string;
  createdAt: number;
  updatedAt: number;
}
export function fetchMe(): Promise<{ ok: boolean; user: UserInfo }> {
  return json("/flock/v1/users/me");
}
export function updateMe(body: {
  nickname?: string;
  bio?: string;
  avatar?: string;
}): Promise<{ ok: boolean; user: UserInfo }> {
  return json("/flock/v1/users/me", { method: "PUT", body: JSON.stringify(body) });
}

// —— 多 Agent 协作平台：知识文档（/flock/v1/knowledge，第二期）——
export interface KnowledgeDoc {
  id: string;
  title: string;
  content: string;
  ownerType: string;
  ownerId: string;
  channelId?: string;
  createdAt: number;
  updatedAt: number;
}
export function fetchKnowledgeDocs(): Promise<{ ok: boolean; docs: KnowledgeDoc[] }> {
  return json("/flock/v1/knowledge");
}
export function createKnowledgeDoc(body: {
  title: string;
  content?: string;
  ownerType?: string;
  ownerId?: string;
  channelId?: string;
}): Promise<{ ok: boolean; doc: KnowledgeDoc }> {
  return json("/flock/v1/knowledge", { method: "POST", body: JSON.stringify(body) });
}
export function updateKnowledgeDoc(
  id: string,
  body: Partial<{ title: string; content: string }>,
): Promise<{ ok: boolean; doc: KnowledgeDoc }> {
  return json(`/flock/v1/knowledge/${id}`, { method: "PUT", body: JSON.stringify(body) });
}
export function deleteKnowledgeDoc(id: string): Promise<{ ok: boolean; deleted: string }> {
  return json(`/flock/v1/knowledge/${id}`, { method: "DELETE", body: JSON.stringify({}) });
}

// —— 多 Agent 协作平台：看板（/flock/v1/boards 第二期）——
export interface BoardInfo {
  id: string;
  name: string;
  description: string;
  ownerType: string;
  ownerId: string;
  createdAt: number;
  updatedAt: number;
}
export interface BoardTask {
  id: string;
  boardId: string;
  title: string;
  description: string;
  assigneeType?: string;
  assigneeId?: string;
  status: "todo" | "doing" | "done";
  priority: "normal" | "low" | "high" | "urgent";
  blockedBy: string[];
  createdAt: number;
  updatedAt: number;
}
export function fetchBoards(): Promise<{ ok: boolean; boards: BoardInfo[] }> {
  return json("/flock/v1/boards");
}
export function createBoard(body: { name: string; description?: string }): Promise<{ ok: boolean; board: BoardInfo }> {
  return json("/flock/v1/boards", { method: "POST", body: JSON.stringify(body) });
}
export function updateBoard(id: string, body: Partial<{ name: string; description: string }>): Promise<{ ok: boolean; board: BoardInfo }> {
  return json(`/flock/v1/boards/${id}`, { method: "PUT", body: JSON.stringify(body) });
}
export function deleteBoard(id: string): Promise<{ ok: boolean; deleted: string }> {
  return json(`/flock/v1/boards/${id}`, { method: "DELETE", body: JSON.stringify({}) });
}
export function fetchBoardDetail(id: string): Promise<{ ok: boolean; board: BoardInfo; tasks: BoardTask[] }> {
  return json(`/flock/v1/boards/${id}`);
}
export function fetchBoardTasks(id: string): Promise<{ ok: boolean; boardId: string; tasks: BoardTask[] }> {
  return json(`/flock/v1/boards/${id}/tasks`);
}
export function createBoardTask(body: {
  boardId: string;
  title: string;
  description?: string;
  assigneeType?: string;
  assigneeId?: string;
  status?: string;
  priority?: string;
}): Promise<{ ok: boolean; task: BoardTask }> {
  return json(`/flock/v1/boards/${body.boardId}/tasks`, { method: "POST", body: JSON.stringify(body) });
}
export function updateBoardTask(id: string, body: Partial<{
  title: string; description: string; assigneeType: string; assigneeId: string; status: string; priority: string;
}>): Promise<{ ok: boolean; task: BoardTask }> {
  return json(`/flock/v1/tasks/${id}`, { method: "PUT", body: JSON.stringify(body) });
}
export function deleteBoardTask(id: string): Promise<{ ok: boolean; deleted: string }> {
  return json(`/flock/v1/tasks/${id}`, { method: "DELETE", body: JSON.stringify({}) });
}

